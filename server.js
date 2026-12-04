// The website starts here. It sends browser requests to the public pages, dashboard,
// or field app. The database helper supplies saved data.
//
// A route matches a web address and a request type. GET usually opens a page or
// downloads data. POST usually submits a form or saves a change.
// In an address, :id stands for a record number and :slug stands for a page name,
// such as "our-story". requireStaff checks sign-in and requireRole checks permissions.
let express = require("express");
let app = express();
const entryStreams = new Set();
let path = require("path");
let bodyParser = require("body-parser");
let session = require("express-session");
let multer = require("multer");
let fs = require("fs");
let { randomBytes } = require("node:crypto");
let { pipeline } = require("node:stream/promises");
let os = require("os");
let bcrypt = require("bcryptjs");
let nodemailer = require("nodemailer");
let { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
let { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
// otplib builds the 6-digit codes that Google Authenticator / Authy show.
let { generateSecret, generate, verify } = require("otplib");

// Checks whether the server is running in its local demo configuration.
function isLocalDemo() {
    return !process.env.DB_HOST;
}

// Builds the demo administrator credentials used only for local testing.
function testAdminConfig() {
    let enabled = String(process.env.TEST_ADMIN_MFA_BYPASS || "").toLowerCase() === "true";
    let username = String(process.env.TEST_ADMIN_USERNAME || "").trim().toLowerCase();
    let password = String(process.env.TEST_ADMIN_PASSWORD || "");
    if (!enabled || !username || !password) return null;
    return { username: username, password: password };
}

// Recognizes the configured demo administrator without treating regular staff as demo users.
function isTestAdmin(staff) {
    let config = testAdminConfig();
    return Boolean(config && staff && String(staff.email || "").toLowerCase() === config.username && staff.role === "admin");
}
const { getDb, closeDb } = require("./src/db");
const { eligibleInquiryOwners, selectInquiryOwner } = require("./src/inquiry-assignment");
const { resetLegacyAppTables, createAppTables, seedLookups, migrateFieldColumns, seedFieldCatalog } = require("./src/schema");
const fieldWork = require("./src/field-work");
const pageTemplates = require("./src/page-templates");
const pageMedia = require("./src/page-media");
const partners = require("./src/partners");
const inquiryDraft = require("./src/inquiry-draft");
const inquiryTriage = require("./src/inquiry-triage");
const impactHighlight = require("./src/impact-highlight");
const audit = require("./src/audit");
const inquiryProtection = require("./src/inquiry-protection");
const assignmentEmail = require("./src/assignment-email");
const flaggedInquiries = require("./src/flagged-inquiries");
const newsletters = require("./src/newsletters");

let STAFF_ROLES = ["admin", "editor", "viewer", "field"];
let FIELD_UPLOAD_DIR = path.join(__dirname, "public", "uploads", "field");
let FIELD_TEMP_DIR = path.join(os.tmpdir(), "intex-field-photos");
let FIELD_PHOTO_BUCKET = process.env.FIELD_PHOTO_BUCKET || "";
let fieldPhotoS3 = FIELD_PHOTO_BUCKET
    ? new S3Client({ region: process.env.AWS_REGION || "us-east-2" })
    : null;
fs.mkdirSync(FIELD_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(FIELD_TEMP_DIR, { recursive: true });
let fieldPhotos = multer({
    dest: FIELD_TEMP_DIR,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: function (req, file, callback) {
        callback(file.mimetype === "image/jpeg" ? null : new Error("Only JPEG photos are accepted."), file.mimetype === "image/jpeg");
    }
});
let pagePhotos = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: pageMedia.MAX_FILE_BYTES },
    fileFilter: function (_req, file, cb) {
        if (!pageMedia.isAllowedMime(file.mimetype)) {
            cb(new Error("bad type"));
            return;
        }
        cb(null, true);
    }
});
const sharedPagePhotos = pageMedia.sharedStorage();
let PROSPECT_STATUSES = ["New", "Contacted", "In conversation", "Partner/Donor", "Closed"];
let PROSPECT_KINDS = ["Person", "Organization"];
let INQUIRY_TYPES = ["donor", "funder", "university", "business", "volunteer", "other"];
let PILLARS = ["Education", "Basic human needs", "Job creation"];
let VALUE_LEVELS = ["low", "medium", "high"];
let SUPPORT_TYPES = ["Funding", "Student projects", "Mentoring", "Expertise", "In-kind support"];
let PAGE_SIZE = 10;
let LOGIN_LOCK_AFTER = 5;
let LOGIN_LOCK_MINUTES = 15;

app.disable("x-powered-by");
app.set("trust proxy", 1);

// Read data sent by forms and phone apps so each route can check and use it.
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

// EJS fills the page templates in views/ with information the server loaded.
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.locals.groupPageBlocks = pageTemplates.groupBlocks;
app.locals.pagePhotoLayout = pageTemplates.photoLayout;
app.locals.localEmployeeCount = 110;

// Field photos must be requested through a route that checks who may see them.
app.use(function (req, res, next) {
    // Field photos must go through the consent-checked route or the staff preview.
    let pathname;
    try {
        pathname = decodeURIComponent(req.path);
    } catch {
        return res.sendStatus(400);
    }
    pathname = path.win32.normalize(pathname).replace(/\\/g, "/");
    if (process.platform === "win32") pathname = pathname.replace(/[. ]+(?=\/|$)/g, "");
    if (/^\/uploads\/field(?:\/|$)/i.test(pathname)) {
        return res.sendStatus(404);
    }
    next();
});
app.use(express.static(path.join(__dirname, "public"), { maxAge: "7d" }));

// Looks up an editor upload by filename and returns the image from its saved storage.
app.get("/uploads/pages/:filename", async (req, res) => {
    let fileKey = "/uploads/pages/" + req.params.filename;
    if (!pageMedia.isAllowedPhotoKey(fileKey)) return res.sendStatus(404);
    let photo = await getDb()("site_media").where({ file_key: fileKey })
        .select("mime_type", "file_data", "stored_in_s3").first();
    if (!photo || !pageMedia.isAllowedMime(photo.mime_type)) return res.sendStatus(404);
    if (!photo.stored_in_s3 && !photo.file_data) return res.sendStatus(404);
    if (photo.stored_in_s3 && !sharedPagePhotos) return res.sendStatus(503);
    let object;
    if (photo.stored_in_s3) {
        try {
            object = await sharedPagePhotos.get(fileKey);
        } catch (err) {
            if (pageMedia.isMissingObject(err)) return res.sendStatus(404);
            console.error("Could not read page photo from S3:", err.name);
            return res.sendStatus(503);
        }
    }
    res.set("Cache-Control", "public, max-age=604800");
    res.set("X-Content-Type-Options", "nosniff");
    res.type(photo.mime_type);
    if (object) {
        if (object.ContentLength != null) res.set("Content-Length", String(object.ContentLength));
        return pipeline(object.Body, res);
    }
    res.send(photo.file_data);
});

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

app.use(function exposeRequestPath(req, res, next) {
    res.locals.requestPath = req.path;
    next();
});

app.use(async function publicChrome(req, res, next) {
    res.locals.menuPages = [];
    try {
        res.locals.menuPages = await loadMenuPages();
    } catch (err) {
        res.locals.menuPages = [];
    }
    let originalSend = res.send.bind(res);
    res.send = function (body) {
        if (typeof body === "string" && body.indexOf("home-header") !== -1) {
            body = pageTemplates.applyPublicChrome(
                body,
                res.locals.menuPages,
                req.path === "/" ? "/" : req.path,
                res.locals.previewSlug || null
            );
        }
        return originalSend(body);
    };
    next();
});

// Checkboxes can arrive as one string or an array. Always treat them as an array.
function asList(value) {
    if (value == null || value === "") return [];
    return Array.isArray(value) ? value : [value];
}

// Returns the request's client IP address for login auditing and inquiry limits.
function clientIp(req) {
    // Express applies the configured trusted-proxy rules when it sets req.ip.
    return (req.ip || "").toString().trim();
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

// Quotes and escapes a value so it stays inside one CSV cell.
function csvCell(value) {
    let text = value == null ? "" : String(value);
    if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
}

// Combines a person's name fields into the label shown in staff screens.
function displayName(row) {
    if (!row) return "";
    if (row.first_name || row.last_name) {
        return [row.first_name, row.last_name].filter(Boolean).join(" ");
    }
    return row.name || row.prospect_name || "";
}

// Splits a combined name into the first and last name fields.
function splitName(full) {
    let text = (full || "").trim();
    if (!text) return { first_name: "", last_name: null };
    let space = text.indexOf(" ");
    if (space === -1) return { first_name: text, last_name: null };
    return { first_name: text.slice(0, space), last_name: text.slice(space + 1) };
}

// Adds a display-ready name to a database record.
function withDisplayName(row, firstKey, lastKey) {
    if (!row) return row;
    row.name = displayName({
        first_name: row[firstKey || "first_name"],
        last_name: row[lastKey || "last_name"],
        name: row.name,
        prospect_name: row.prospect_name
    });
    if (row.password_hash != null && row.password_set == null) {
        row.password_set = Boolean(row.password_hash);
    }
    return row;
}

// Checks whether the current database connection is using SQLite.
function isSqlite() {
    return getDb().client.config.client === "sqlite3";
}

// Translate stored block fields into the names the templates and editor expect, including older links stored in the photo field.
function presentBlock(block) {
    if (!block) return block;
    if (block.body_text != null && block.text == null) block.text = block.body_text;
    let key = block.photo_file_key != null ? block.photo_file_key : block.photo_file;
    if (key && key.indexOf("/images/") !== 0 && (key.indexOf("/contact") === 0 || key.indexOf("http") === 0)) {
        block.record_type = key;
        block.photo_file = null;
    } else {
        block.photo_file = key || block.photo_file;
    }
    return block;
}

// Turns blank optional form values into null before database writes.
function emptyToNull(value) {
    let text = (value == null ? "" : String(value)).trim();
    return text ? text : null;
}

// Reads first and last names from the submitted form fields.
function namesFromBody(body, firstKey, lastKey, combinedKey) {
    let first = (body[firstKey] || "").trim();
    let last = emptyToNull(body[lastKey]);
    if (!first && combinedKey && body[combinedKey]) {
        return splitName(body[combinedKey]);
    }
    return { first_name: first, last_name: last };
}

// Backfill separate name fields from older records before routes use them.
async function splitLegacyNameColumn(db, tableName, pk, fromCol, firstCol, lastCol, requiredFirst) {
    if (!(await db.schema.hasTable(tableName))) return;
    let hasOld = await db.schema.hasColumn(tableName, fromCol);
    let hasFirst = await db.schema.hasColumn(tableName, firstCol);
    if (!hasFirst) {
        await db.schema.table(tableName, function (table) {
            table.string(firstCol);
            table.string(lastCol);
        });
    }
    if (hasOld) {
        let rows = await db(tableName).select(pk, fromCol, firstCol);
        for (let row of rows) {
            if (row[firstCol]) continue;
            let parts = splitName(row[fromCol]);
            let first = parts.first_name || (requiredFirst === false ? null : "Unknown");
            await db(tableName).where(pk, row[pk]).update({
                [firstCol]: first,
                [lastCol]: parts.last_name
            });
        }
        await db.schema.table(tableName, function (table) {
            table.dropColumn(fromCol);
        });
    }
}

// Handles staff choices.
async function staffChoices() {
    let people = await getDb()("staff").where({ active: true }).orderBy("last_name").orderBy("first_name");
    people.forEach(function (person) { withDisplayName(person); });
    return people;
}

// Optional email for inquiry auto-replies and owner notices. MFA does not use email.
async function sendMail(to, subject, text, options) {
    options = options || {};
    if (!to) return false;
    if (!process.env.SMTP_HOST) {
        console.log("Email was not sent because SMTP_HOST is not configured.");
        return false;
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
    let message = {
        from: process.env.MAIL_FROM || process.env.SMTP_USER,
        to: to,
        subject: String(subject || "").replace(/[\r\n]+/g, " ").slice(0, 200),
        text: text
    };
    if (options.html) message.html = options.html;
    if (options.replyTo) message.replyTo = options.replyTo;
    await transporter.sendMail(message);
    return true;
}
app.sendMail = sendMail;

// Email a staff member a direct link to the prospect record they own.
async function sendProspectAssignmentNotice(req, prospectId, ownerId) {
    if (!ownerId) return;
    try {
        let db = getDb();
        let owner = await db("staff").where({ staff_id: ownerId, active: true }).first();
        let prospect = await loadProspectRecord(prospectId);
        if (!owner || !owner.email || !prospect) return;
        let baseUrl = process.env.PUBLIC_SITE_URL || (req.protocol + "://" + req.get("host"));
        let notice = assignmentEmail.buildAssignedProspectEmail(prospect, baseUrl);
        await sendMail(owner.email, notice.subject, notice.text, { html: notice.html });
    } catch (err) {
        // Saving the assignment should still succeed if email delivery is unavailable.
        console.error("Prospect assignment email failed:", err && err.message);
    }
}

// Email a reminder five days after assignment if staff have not sent an email.
// Claim each due reminder before sending so overlapping background runs do not send the same notice.
async function sendOverdueAssignmentReminders() {
    let baseUrl = process.env.PUBLIC_SITE_URL;
    if (!baseUrl || !process.env.SMTP_HOST) return;
    let db = getDb();
    let now = new Date();
    let cutoff = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
    let staleClaim = new Date(now.getTime() - 60 * 60 * 1000);
    let due = await db("prospect")
        .join("inquiry", "inquiry.inquiry_id", "prospect.inquiry_id")
        .join("contact", "contact.contact_id", "inquiry.contact_id")
        .join("staff as owner", "owner.staff_id", "prospect.owner_staff_id")
        .whereNull("prospect.email_sent_at")
        .whereNull("prospect.assignment_reminder_sent_at")
        .whereNotNull("prospect.owner_staff_id")
        .where("owner.active", true)
        .whereNotNull("owner.email")
        .whereRaw("coalesce(prospect.owner_assigned_at, prospect.created_at) <= ?", [cutoff])
        .where(function () {
            this.whereNull("prospect.assignment_reminder_claimed_at")
                .orWhere("prospect.assignment_reminder_claimed_at", "<", staleClaim);
        })
        .select("prospect.prospect_id", "prospect.owner_staff_id", "contact.first_name", "contact.last_name", "contact.email as prospect_email", "owner.email as owner_email", "owner.first_name as owner_first_name");

    for (let row of due) {
        let claimedAt = new Date();
        let claimed = await db("prospect")
            .where({ prospect_id: row.prospect_id, owner_staff_id: row.owner_staff_id })
            .whereNull("email_sent_at")
            .whereNull("assignment_reminder_sent_at")
            .where(function () {
                this.whereNull("assignment_reminder_claimed_at")
                    .orWhere("assignment_reminder_claimed_at", "<", staleClaim);
            })
            .update({ assignment_reminder_claimed_at: claimedAt });
        if (!claimed) continue;

        let name = [row.first_name, row.last_name].filter(Boolean).join(" ") || row.prospect_email || "the prospect";
        let link = assignmentEmail.recordLink(baseUrl, row.prospect_id);
        let firstName = row.owner_first_name || "there";
        let subject = "Reminder: follow up with " + name;
        let text = "Hello " + firstName + ",\n\n" + name + " was assigned to you more than five days ago and has not yet received an email from the staff record. Please review the inquiry and follow up when appropriate.\n\nOpen the inquiry: " + link + "\n\nSolomon Rise & Care";
        let safeName = htmlEscape(name);
        let safeFirstName = htmlEscape(firstName);
        let safeLink = htmlEscape(link);
        let html = '<div style="font-family:Arial,sans-serif;line-height:1.5;color:#1c1917"><p>Hello ' + safeFirstName + ',</p><p><strong>' + safeName + '</strong> was assigned to you more than five days ago and has not yet received an email from the staff record. Please review the inquiry and follow up when appropriate.</p><p><a href="' + safeLink + '">Open the inquiry record</a></p><p>Solomon Rise &amp; Care</p></div>';
        try {
            await sendMail(row.owner_email, subject, text, { html: html });
            await db("prospect").where({ prospect_id: row.prospect_id, owner_staff_id: row.owner_staff_id })
                .update({ assignment_reminder_sent_at: new Date(), assignment_reminder_claimed_at: null });
        } catch (err) {
            await db("prospect").where({ prospect_id: row.prospect_id, owner_staff_id: row.owner_staff_id })
                .update({ assignment_reminder_claimed_at: null });
            console.error("Assignment reminder email failed:", err && err.message);
        }
    }
}

// Handles html escape.
function htmlEscape(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;").replace(/'/g, "&#39;");
}

// Calculates the date range for the most recently completed Monday-to-Sunday week.
function previousFullWeek(now) {
    let end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    let weekday = end.getUTCDay();
    let daysSinceSunday = weekday;
    if (daysSinceSunday === 0) daysSinceSunday = 7;
    end.setUTCDate(end.getUTCDate() - daysSinceSunday);
    let start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 6);
    // Formats a date as an ISO YYYY-MM-DD string.
    let iso = function (date) { return date.toISOString().slice(0, 10); };
    return { startDate: iso(start), endDate: iso(end), weekKey: iso(start) };
}

// Create one reviewable weekly draft. Staff must edit/review and send it themselves.
async function generateWeeklyNewsletter() {
    if (!process.env.GEMINI_API_KEY) return;
    try {
        let week = previousFullWeek(new Date());
        await newsletters.createWeeklyDraftIfNeeded(getDb(), Object.assign(week, { apiKey: process.env.GEMINI_API_KEY }));
    } catch (err) {
        console.error("Weekly newsletter draft failed:", err && (err.code || err.message));
    }
}

// Create the ERD tables if they are missing. Safe to run on every start.
async function ensureTables() {
    let db = getDb();
    await resetLegacyAppTables(db);
    await createAppTables(db);
    await migrateFieldColumns(db);
    await splitLegacyNameColumn(db, "staff", "staff_id", "name", "first_name", "last_name");
    await seedLookups(db);
    await seedFieldCatalog(db);
    if (!fs.existsSync(FIELD_UPLOAD_DIR)) {
        fs.mkdirSync(FIELD_UPLOAD_DIR, { recursive: true });
    }

    if (!(await db.schema.hasColumn("staff", "password_hash"))) {
        await db.schema.table("staff", function (table) {
            table.text("password_hash");
        });
    }
    if (!(await db.schema.hasColumn("staff", "mfa_secret"))) {
        await db.schema.table("staff", function (table) {
            table.string("mfa_secret");
        });
    }

    // Local-only test login so you can click through Inquiries and Users.
    if (isLocalDemo()) {
        let demoEmail = "demo@solomonrise.org";
        let demo = await db("staff").where({ email: demoEmail }).first();
        if (!demo) {
            let secret = generateSecret();
            let staffId = await insertAndId("staff", {
                email: demoEmail,
                first_name: "Demo",
                last_name: "Admin",
                role: "admin",
                active: true,
                mfa_enrolled: false,
                password_hash: await bcrypt.hash("demo123", 10),
                mfa_secret: secret
            }, "staff_id");
            let newStatus = await statusId("New");
            let contactId = await insertAndId("contact", {
                first_name: "Maya",
                last_name: "Chen",
                email: "maya.chen@example.com",
                phone: "8015550142",
                country: "United States"
            }, "contact_id");
            let now = new Date();
            let inquiryId = await insertAndId("inquiry", {
                contact_id: contactId,
                inquiry_type: "donor",
                message: "I want to help pay school fees for member families.",
                source_page: "/donate",
                giving_range: "1000-2000",
                consent_to_contact: true,
                consent_recorded_at: now,
                newsletter: true,
                submitted_at: now
            }, "inquiry_id");
            let prospectId = await insertAndId("prospect", {
                inquiry_id: inquiryId,
                owner_staff_id: staffId,
                current_status_id: newStatus
            }, "prospect_id");
            await db("status_change").insert({
                prospect_id: prospectId,
                to_status_id: newStatus,
                changed_by_staff_id: staffId
            });
            let education = await db("pillar").where({ pillar_name: "Education" }).first();
            if (education) {
                await db("prospect_pillar").insert({ prospect_id: prospectId, pillar_id: education.pillar_id });
            }
            await db("prospect_note").insert({
                prospect_id: prospectId,
                author_staff_id: staffId,
                note_text: "Sample note so you can see the record page."
            });
        }
        let fieldEmail = "field@solomonrise.org";
        let fieldPerson = await db("staff").where({ email: fieldEmail }).first();
        if (!fieldPerson) {
            await db("staff").insert({
                email: fieldEmail,
                first_name: "Demo",
                last_name: "Field",
                role: "field",
                active: true,
                mfa_enrolled: false,
                password_hash: await bcrypt.hash("demo123", 10),
                hourly_wage: 20,
                wage_currency: "SBD"
            });
        }
    }

    if (process.env.STAFF_SEED_EMAIL && process.env.STAFF_SEED_PASSWORD) {
        let seedEmail = process.env.STAFF_SEED_EMAIL.trim().toLowerCase();
        let existingSeed = await db("staff").where({ email: seedEmail }).first();
        if (!existingSeed) {
            let seedName = splitName(process.env.STAFF_SEED_NAME || "Admin");
            await db("staff").insert({
                email: seedEmail,
                first_name: seedName.first_name || "Admin",
                last_name: seedName.last_name,
                role: "admin",
                active: true,
                mfa_enrolled: false,
                password_hash: await bcrypt.hash(process.env.STAFF_SEED_PASSWORD, 10)
            });
        }
    }

    // An explicitly enabled test administrator can skip MFA. Keep this account
    // disabled by default and require all three environment properties so a
    // production deployment cannot gain a bypass by accident.
    let testAdmin = testAdminConfig();
    if (testAdmin) {
        let existingTestAdmin = await db("staff").where({ email: testAdmin.username }).first();
        let testAdminHash = await bcrypt.hash(testAdmin.password, 10);
        if (existingTestAdmin) {
            await db("staff").where({ staff_id: existingTestAdmin.staff_id }).update({
                first_name: "Admin",
                last_name: "Tester",
                role: "admin",
                active: true,
                password_hash: testAdminHash
            });
        } else {
            await db("staff").insert({
                email: testAdmin.username,
                first_name: "Admin",
                last_name: "Tester",
                role: "admin",
                active: true,
                mfa_enrolled: false,
                password_hash: testAdminHash
            });
        }
    }

    await seedManagedPages();
    await backfillInquirySubmissionHistory(db);
}


// Reload the staff record for each request so role changes and deactivation take effect without a new login.
async function loadStaff(staffId) {
    if (!staffId) return null;
    let staff = await getDb()("staff").where({ staff_id: staffId, active: true }).first();
    return withDisplayName(staff);
}

// Handles require mfa enrollment.
function requireMfaEnrollment(req, res, staff) {
    if (isTestAdmin(staff) || (staff.mfa_enrolled && staff.mfa_secret)) return true;
    req.session.pendingStaffId = staff.staff_id;
    req.session.staffId = null;
    if (req.path && req.path.indexOf("/field/api/") === 0) {
        res.status(401).json({ error: "mfa_setup_required", setup_url: "/admin/mfa" });
    } else {
        res.redirect("/admin/mfa");
    }
    return false;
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
        if (staff.role === "field" && String(req.path || "").indexOf("/admin") === 0) {
            return res.redirect("/field");
        }
        if (!requireMfaEnrollment(req, res, staff)) return;
        req.staff = staff;
        next();
    }).catch(next);
}

let SESSION_COOKIE = "connect.sid";
let REMEMBER_MS = 14 * 24 * 60 * 60 * 1000;

// Sets remember flag.
function setRememberFlag(req) {
    req.session.rememberMe = req.body && req.body.remember === "yes";
}

// Apply the remember-me duration after the final sign-in step.
function applySessionLength(req) {
    if (req.session.rememberMe) {
        req.session.cookie.maxAge = REMEMBER_MS;
    } else {
        req.session.cookie.expires = false;
    }
}

// Handles destroy staff session.
function destroyStaffSession(req, res, dest) {
    req.session.destroy(function () {
        res.clearCookie(SESSION_COOKIE, { path: "/" });
        res.redirect(dest);
    });
}

// Handles require field staff.
function requireFieldStaff(req, res, next) {
    if (!req.session.staffId) {
        if (req.path && req.path.indexOf("/field/api/") === 0) {
            return res.status(401).json({ error: "sign in" });
        }
        return res.redirect("/field/login");
    }
    loadStaff(req.session.staffId).then(function (staff) {
        if (!staff) {
            req.session.destroy(function () {
                res.clearCookie(SESSION_COOKIE, { path: "/" });
                if (req.path && req.path.indexOf("/field/api/") === 0) {
                    res.status(401).json({ error: "sign in" });
                } else {
                    res.redirect("/field/login");
                }
            });
            return;
        }
        if (!requireMfaEnrollment(req, res, staff)) return;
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

// S3 keeps shared field photos private. Only these routes create short-lived links to them.
async function redirectToFieldPhoto(res, photoFileKey) {
    let match = String(photoFileKey || "").match(/^s3:\/\/([^/]+)\/(.+)$/);
    if (!match || !fieldPhotoS3 || match[1] !== FIELD_PHOTO_BUCKET) {
        return res.sendStatus(404);
    }
    let url = await getSignedUrl(fieldPhotoS3, new GetObjectCommand({
        Bucket: match[1],
        Key: match[2]
    }), { expiresIn: 300 });
    res.redirect(302, url);
}

// Checks whether edit crm.
function canEditCrm(staff) {
    return staff && (staff.role === "admin" || staff.role === "editor");
}

// Look back at recorded login failures to apply the password attempt limit.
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

// Records login.
async function recordLogin(staffId, result, ip, attemptedEmail) {
    await getDb()("login_attempt").insert({
        staff_id: staffId || null,
        attempted_email: (attemptedEmail || "").trim().toLowerCase() || "unknown",
        result: result,
        ip_address: ip || null
    });
}

// Handles status id.
async function statusId(name) {
    let row = await getDb()("crm_status").where({ status_name: name }).first();
    return row ? row.crm_status_id : null;
}

// Match contacts by normalized email before creating another contact.
async function findOrCreateContact(person) {
    let db = getDb();
    let existing = await db("contact").where({ email: person.email }).first();
    if (existing) {
        await db("contact").where({ contact_id: existing.contact_id }).update({
            first_name: person.first_name || existing.first_name,
            last_name: person.last_name,
            phone: person.phone || existing.phone,
            country: person.country || existing.country
        });
        return existing.contact_id;
    }
    return insertAndId("contact", {
        first_name: person.first_name,
        last_name: person.last_name,
        email: person.email,
        phone: person.phone || null,
        country: person.country || null
    }, "contact_id");
}

// Finds an existing organization by name or creates it when needed.
async function findOrCreateOrganization(name, kind) {
    let orgName = (name || "").trim();
    if (!orgName) return null;
    let db = getDb();
    let existing = await db("organization").where({ organization_name: orgName }).first();
    if (existing) return existing.organization_id;
    return insertAndId("organization", {
        organization_name: orgName,
        organization_kind: kind || "other"
    }, "organization_id");
}

// Handles org kind from inquiry.
function orgKindFromInquiry(type) {
    if (type === "funder") return "funder";
    if (type === "business") return "business partner";
    if (type === "university") return "university";
    return "organization";
}

// Handles inquiry type from body.
function inquiryTypeFromBody(value) {
    let allowed = ["donor", "funder", "university", "business", "volunteer", "other"];
    return allowed.indexOf(value) === -1 ? "other" : value;
}

// Handles giving range label.
function givingRangeLabel(value) {
    let map = {
        "not-sure": "I am not sure yet",
        discuss: "I would rather discuss it",
        "has-range": "I have a range in mind"
    };
    return map[value] || emptyToNull(value);
}

// Formats stamp.
function formatStamp(value) {
    if (value == null || value === "") return "";
    let date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

// Handles decorate prospect.
function decorateProspect(row) {
    if (!row) return row;
    row.first_name = row.first_name || row.contact_first_name;
    row.last_name = row.last_name || row.contact_last_name;
    row.organization = row.organization_name || "";
    row.prospect_kind = row.inquiry_id ? (row.organization ? "Organization" : "Person") : "Organization";
    row.prospect_name = row.inquiry_id ? displayName(row) : (row.organization || displayName(row));
    row.owner_name = displayName({ first_name: row.owner_first_name, last_name: row.owner_last_name });
    row.contact_name = displayName({ first_name: row.contact_first_name, last_name: row.contact_last_name });
    if (row.email_sent_at) row.email_sent_at = formatStamp(row.email_sent_at);
    if (row.email_draft_at) row.email_draft_at = formatStamp(row.email_draft_at);
    row.spam_hint = inquiryTriage.spamHintLabel(row.spam_guess, truthyFlag(row.is_spam));
    return row;
}

// Handles prospect list query.
function prospectListQuery(db) {
    return db("prospect")
        .leftJoin("inquiry", "inquiry.inquiry_id", "prospect.inquiry_id")
        .leftJoin("contact", "contact.contact_id", "inquiry.contact_id")
        .leftJoin("organization as inquiry_org", "inquiry_org.organization_id", "inquiry.organization_id")
        .leftJoin("organization as prospect_org", "prospect_org.organization_id", "prospect.organization_id")
        .leftJoin("crm_status", "crm_status.crm_status_id", "prospect.current_status_id")
        .leftJoin("staff as owner", "owner.staff_id", "prospect.owner_staff_id");
}

// Loads prospect record.
async function loadProspectRecord(id) {
    let db = getDb();
    let row = await prospectListQuery(db)
        .select(
            "prospect.prospect_id",
            "prospect.inquiry_id",
            "prospect.organization_id",
            "prospect.owner_staff_id",
            "prospect.current_status_id",
            "prospect.email_draft_subject",
            "prospect.email_draft_body",
            "prospect.email_draft_at",
            "prospect.email_sent_at",
            "contact.contact_id",
            "contact.first_name as contact_first_name",
            "contact.last_name as contact_last_name",
            "contact.email",
            "contact.phone",
            "contact.country",
            "inquiry.inquiry_type",
            "inquiry.message",
            "inquiry.source_page",
            "inquiry.university_program",
            "inquiry.giving_range",
            "inquiry.estimated_amount",
            "inquiry.currency",
            "inquiry.consent_to_contact",
            "inquiry.newsletter",
            "inquiry.likely_value",
            "inquiry.is_spam",
            "inquiry.spam_guess",
            db.raw("coalesce(prospect_org.organization_name, inquiry_org.organization_name) as organization_name"),
            "owner.first_name as owner_first_name",
            "owner.last_name as owner_last_name",
            "crm_status.status_name as current_status"
        )
        .where("prospect.prospect_id", id)
        .first();
    if (!row) return null;
    decorateProspect(row);
    row.status_name = row.current_status;
    row.source_page = row.source_page;
    row.university_program = row.university_program;
    return row;
}

// Validates inquiry email.
function validInquiryEmail(value) {
    let email = String(value || "").trim().toLowerCase();
    if (!email || email.indexOf("@") === -1) return "";
    return email;
}

// Loads inquiry draft facts.
async function loadInquiryDraftFacts(prospect) {
    let db = getDb();
    let pillars = await db("prospect_pillar")
        .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
        .where("prospect_pillar.prospect_id", prospect.prospect_id)
        .select("pillar.pillar_name as pillar");
    let supports = await db("prospect_support")
        .join("support_type", "support_type.support_type_id", "prospect_support.support_type_id")
        .where("prospect_support.prospect_id", prospect.prospect_id)
        .select("support_type.support_name as support_type");
    let notes = await db("prospect_note")
        .where("prospect_id", prospect.prospect_id)
        .orderBy("note_at", "desc")
        .limit(8)
        .select("note_text");
    let amount = "";
    if (prospect.estimated_amount) {
        amount = String(prospect.currency || "") + " " + String(prospect.estimated_amount);
    }
    return {
        first_name: prospect.first_name || prospect.contact_first_name,
        last_name: prospect.last_name || prospect.contact_last_name,
        email: prospect.email,
        country: prospect.country,
        organization: prospect.organization,
        inquiry_type: prospect.inquiry_type,
        pillars: pillars.map(function (row) { return row.pillar; }).join(", "),
        supports: supports.map(function (row) { return row.support_type; }).join(", "),
        giving_range: prospect.giving_range,
        amount: amount.trim(),
        university_program: prospect.university_program,
        source_page: prospect.source_page,
        message: prospect.message,
        notes: notes.map(function (row) { return row.note_text; })
    };
}

// Handles mark prospect contacted.
async function markProspectContacted(prospectId, staffId) {
    let db = getDb();
    let previous = await db("prospect").where({ prospect_id: prospectId }).first();
    if (!previous) return;
    let current = await db("crm_status").where({ crm_status_id: previous.current_status_id }).first();
    if (!current || current.status_name !== "New") return;
    let toStatus = await statusId("Contacted");
    if (!toStatus) return;
    await db("prospect").where({ prospect_id: prospectId }).update({ current_status_id: toStatus });
    await db("status_change").insert({
        prospect_id: prospectId,
        from_status_id: previous.current_status_id,
        to_status_id: toStatus,
        changed_by_staff_id: staffId
    });
}

// Add only the filters supplied by the staff list request.
function applyProspectFilters(db, query, reqQuery) {
    let mine = reqQuery.owner === "me";
    if (mine && reqQuery.staffId) {
        query = query.where("prospect.owner_staff_id", reqQuery.staffId);
    }
    if (reqQuery.status) {
        query = query.where("crm_status.status_name", reqQuery.status);
    }
    if (reqQuery.kind === "Person") {
        query = query.whereNotNull("prospect.inquiry_id").whereNull("inquiry.organization_id");
    }
    if (reqQuery.kind === "Organization") {
        query = query.where(function () {
            this.whereNotNull("prospect.organization_id").orWhereNotNull("inquiry.organization_id");
        });
    }
    if (reqQuery.owner_id) {
        query = query.where("prospect.owner_staff_id", reqQuery.owner_id);
    }
    if (reqQuery.pillar) {
        query = query.whereIn("prospect.prospect_id", function () {
            this.select("prospect_pillar.prospect_id")
                .from("prospect_pillar")
                .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
                .where("pillar.pillar_name", reqQuery.pillar);
        });
    }
    if (reqQuery.spam === "hide") {
        query = query.where(function () {
            this.where("inquiry.is_spam", false).orWhereNull("inquiry.is_spam");
        });
    }
    if (reqQuery.spam === "only") {
        query = query.where("inquiry.is_spam", true);
    }
    let extra = (reqQuery.extra_value || "").trim().toLowerCase();
    if (extra && reqQuery.extra_field === "email") {
        query = query.whereRaw("lower(coalesce(contact.email, '')) like ?", ["%" + extra + "%"]);
    }
    if (extra && reqQuery.extra_field === "country") {
        query = query.whereRaw("lower(coalesce(contact.country, '')) like ?", ["%" + extra + "%"]);
    }
    return query;
}

// Lists prospects.
async function listProspects(reqQuery, staffId, pageSize) {
    let db = getDb();
    let size = pageSize || PAGE_SIZE;
    let page = Math.max(1, Number(reqQuery.page) || 1);
    let offset = (page - 1) * size;
    let filterQuery = Object.assign({}, reqQuery, { staffId: staffId });

    let base = prospectListQuery(db);
    base = applyProspectFilters(db, base, filterQuery);
    if (reqQuery.q) {
        let needle = "%" + String(reqQuery.q).toLowerCase() + "%";
        base = base.where(function () {
            this.whereRaw("lower(trim(coalesce(contact.first_name, '') || ' ' || coalesce(contact.last_name, ''))) like ?", [needle])
                .orWhereRaw("lower(coalesce(contact.email, '')) like ?", [needle])
                .orWhereRaw("lower(coalesce(inquiry_org.organization_name, '')) like ?", [needle])
                .orWhereRaw("lower(coalesce(prospect_org.organization_name, '')) like ?", [needle]);
        });
    }

    let countRow = await base.clone().countDistinct("prospect.prospect_id as total").first();
    let total = Number(countRow && countRow.total ? countRow.total : 0);

    let rows = await base.clone()
        .select(
            "prospect.prospect_id",
            "prospect.inquiry_id",
            "prospect.organization_id",
            "prospect.owner_staff_id",
            "prospect.created_at",
            "contact.first_name as contact_first_name",
            "contact.last_name as contact_last_name",
            "contact.email",
            "inquiry.estimated_amount",
            "inquiry.giving_range",
            "inquiry.currency",
            "inquiry.submitted_at",
            "inquiry.likely_value",
            "inquiry.is_spam",
            "inquiry.spam_guess",
            db.raw("coalesce(prospect_org.organization_name, inquiry_org.organization_name) as organization_name"),
            "owner.first_name as owner_first_name",
            "owner.last_name as owner_last_name",
            "crm_status.status_name as current_status"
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
        decorateProspect(row);
        let opened = row.submitted_at || row.created_at || new Date();
        row.needs_reply = row.current_status === "New"
            && !notesByProspect[row.prospect_id]
            && weekdayCount(opened, new Date()) >= 5;
    });

    return { rows: rows, total: total, page: page, pages: Math.max(1, Math.ceil(total / size)) };
}

// Handles pillar label.
function pillarLabel(value) {
    let map = {
        education: "Education",
        "basic-needs": "Basic human needs",
        "job-creation": "Job creation"
    };
    return map[value] || value;
}

// Handles support label.
function supportLabel(value) {
    let map = {
        funding: "Funding",
        "student-projects": "Student projects",
        mentoring: "Mentoring",
        expertise: "Expertise",
        "in-kind": "In-kind support"
    };
    return map[value] || value;
}

// Saves pillars and support.
async function savePillarsAndSupport(prospectId, pillars, supports) {
    let db = getDb();
    await db("prospect_pillar").where({ prospect_id: prospectId }).del();
    await db("prospect_support").where({ prospect_id: prospectId }).del();
    for (let pillar of pillars || []) {
        let name = pillarLabel(pillar);
        if (!name) continue;
        let row = await db("pillar").where({ pillar_name: name }).first();
        if (row) await db("prospect_pillar").insert({ prospect_id: prospectId, pillar_id: row.pillar_id });
    }
    for (let support of supports || []) {
        let name = supportLabel(support);
        if (!name) continue;
        let row = await db("support_type").where({ support_name: name }).first();
        if (row) await db("prospect_support").insert({ prospect_id: prospectId, support_type_id: row.support_type_id });
    }
}

// Saves primary pillar.
async function savePrimaryPillar(prospectId, pillarName) {
    let name = pillarLabel(pillarName);
    if (PILLARS.indexOf(name) === -1) return;
    let db = getDb();
    await db("prospect_pillar").where({ prospect_id: prospectId }).del();
    let row = await db("pillar").where({ pillar_name: name }).first();
    if (row) await db("prospect_pillar").insert({ prospect_id: prospectId, pillar_id: row.pillar_id });
}

// Handles truthy flag.
function truthyFlag(value) {
    return value === true || value === 1 || value === "1" || value === "true" || value === "yes";
}

// Defines text.
function fieldText(value) {
    if (value == null || value === "") return "";
    if (value === true || value === 1) return "true";
    if (value === false || value === 0) return "false";
    return String(value);
}

// Handles primary pillar name.
async function primaryPillarName(prospectId) {
    let row = await getDb()("prospect_pillar")
        .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
        .where("prospect_pillar.prospect_id", prospectId)
        .select("pillar.pillar_name")
        .first();
    return row ? row.pillar_name : "";
}

// Handles staff roster for triage.
async function staffRosterForTriage() {
    let db = getDb();
    let people = await db("staff")
        .where({ active: true })
        .select("staff_id", "first_name", "last_name", "role");
    let closed = await db("crm_status").where({ status_name: "Closed" }).first();
    let counts = db("prospect")
        .select("owner_staff_id")
        .count("prospect_id as total")
        .whereNotNull("owner_staff_id")
        .groupBy("owner_staff_id");
    if (closed) counts = counts.whereNot("current_status_id", closed.crm_status_id);
    counts = await counts;
    let byId = {};
    counts.forEach(function (row) {
        byId[row.owner_staff_id] = Number(row.total || 0);
    });
    return eligibleInquiryOwners(people).map(function (person) {
        return {
            staff_id: person.staff_id,
            name: displayName(person),
            role: person.role,
            open_count: byId[person.staff_id] || 0
        };
    });
}

// Handles live triage values.
async function liveTriageValues(prospect) {
    return {
        inquiry_type: prospect.inquiry_type || "",
        pillar: await primaryPillarName(prospect.prospect_id),
        likely_value: prospect.likely_value || "",
        is_spam: truthyFlag(prospect.is_spam),
        owner_staff_id: prospect.owner_staff_id || null
    };
}

// Compare staff changes against the suggested values for triage reporting.
async function logTriageOverrides(prospectId, staffId, actual) {
    let db = getDb();
    if (!(await db.schema.hasTable("inquiry_triage"))) return;
    let snapshot = await db("inquiry_triage").where({ prospect_id: prospectId }).first();
    if (!snapshot) return;
    let pairs = [
        ["inquiry_type", snapshot.predicted_inquiry_type, actual.inquiry_type],
        ["pillar", snapshot.predicted_pillar_name, actual.pillar],
        ["likely_value", snapshot.predicted_likely_value, actual.likely_value],
        ["is_spam", truthyFlag(snapshot.predicted_is_spam), actual.is_spam],
        ["owner", snapshot.predicted_owner_staff_id, actual.owner_staff_id]
    ];
    for (let i = 0; i < pairs.length; i += 1) {
        let field = pairs[i][0];
        let predicted = fieldText(pairs[i][1]);
        let value = fieldText(pairs[i][2]);
        if (predicted === value) continue;
        await db("triage_override").insert({
            prospect_id: prospectId,
            staff_id: staffId || null,
            field_name: field,
            predicted_value: predicted,
            actual_value: value
        });
    }
    if (!snapshot.confirmed_at) {
        await db("inquiry_triage").where({ prospect_id: prospectId }).update({ confirmed_at: new Date() });
    }
}

// Handles triage accuracy.
async function triageAccuracy() {
    let empty = {
        inquiry_type: { matches: 0, total: 0 },
        pillar: { matches: 0, total: 0 },
        likely_value: { matches: 0, total: 0 },
        is_spam: { matches: 0, total: 0 },
        owner: { matches: 0, total: 0 }
    };
    let db = getDb();
    if (!(await db.schema.hasTable("inquiry_triage"))) return empty;
    let rows = await db("inquiry_triage");
    let overrides = await db("triage_override").select("prospect_id", "field_name");
    let missed = {};
    overrides.forEach(function (row) {
        missed[row.field_name] = missed[row.field_name] || {};
        missed[row.field_name][row.prospect_id] = true;
    });
    let fields = ["inquiry_type", "pillar", "likely_value", "is_spam", "owner"];
    fields.forEach(function (field) {
        empty[field].total = rows.length;
        let missCount = missed[field] ? Object.keys(missed[field]).length : 0;
        empty[field].matches = Math.max(0, rows.length - missCount);
    });
    return empty;
}

// Applies inquiry triage.
async function applyInquiryTriage(prospectId) {
    try {
        let db = getDb();
        if (!(await db.schema.hasTable("inquiry_triage"))) return;
        let existing = await db("inquiry_triage").where({ prospect_id: prospectId }).first();
        if (existing) return;
        let prospect = await loadProspectRecord(prospectId);
        if (!prospect || !prospect.inquiry_id) return;
        let facts = await loadInquiryDraftFacts(prospect);
        let roster = await staffRosterForTriage();
        let result = await inquiryTriage.classifyInquiry({
            inquiry: facts,
            staff: roster
        });
        let inquiryType = inquiryTriage.INQUIRY_TYPES.indexOf(result.inquiry_type) === -1
            ? prospect.inquiry_type
            : result.inquiry_type;
        let likelyValue = inquiryTriage.VALUE_LEVELS.indexOf(result.likely_value) === -1
            ? "medium"
            : result.likely_value;
        let isSpam = Boolean(result.is_spam);
        await db("inquiry").where({ inquiry_id: prospect.inquiry_id }).update({
            inquiry_type: inquiryType,
            likely_value: likelyValue,
            is_spam: isSpam,
            spam_guess: isSpam ? (result.spam_guess || "potential") : null
        });
        if (result.pillar) await savePrimaryPillar(prospectId, result.pillar);
        let ownerId = prospect.owner_staff_id || selectInquiryOwner(roster);
        if (ownerId && !prospect.owner_staff_id) {
            await db("prospect").where({ prospect_id: prospectId }).update({
                owner_staff_id: ownerId,
                owner_assigned_at: new Date(),
                assignment_reminder_claimed_at: null,
                assignment_reminder_sent_at: null
            });
        }
        await db("inquiry_triage").insert({
            prospect_id: prospectId,
            predicted_inquiry_type: inquiryType,
            predicted_pillar_name: result.pillar || null,
            predicted_likely_value: likelyValue,
            predicted_is_spam: isSpam,
            predicted_owner_staff_id: ownerId,
            model_name: result.model_name || "rules",
            reason: result.reason || "",
            applied_at: new Date()
        });
    } catch (err) {
        console.error("Inquiry triage failed", err && err.message || err);
    }
}

// Keep only a same-site page path so form input cannot save an outside URL.
function normalizeSourcePage(value) {
    if (typeof value !== "string") return "/contact";
    let sourcePage = value.trim();
    if (!sourcePage || sourcePage.length > 255 || !sourcePage.startsWith("/") ||
        sourcePage.startsWith("//") || sourcePage.includes("\\") || /[\u0000-\u001f]/.test(sourcePage)) {
        return "/contact";
    }
    try {
        let parsed = new URL(sourcePage, "https://src.invalid");
        return parsed.origin === "https://src.invalid" ? parsed.pathname : "/contact";
    } catch (err) {
        return "/contact";
    }
}

// Read the page that linked to Contact, but ignore external referrers and query details.
function contactSourcePage(req) {
    let referrer = req.get("referer");
    let requestHost = req.get("host");
    if (!referrer || !requestHost) return "/contact";
    try {
        let referrerUrl = new URL(referrer);
        if (referrerUrl.host.toLowerCase() !== requestHost.toLowerCase()) return "/contact";
        return normalizeSourcePage(referrerUrl.pathname);
    } catch (err) {
        return "/contact";
    }
}

// Creates inquiry prospect.
async function createInquiryProspect(input, ownerStaffId) {
    let db = getDb();
    ownerStaffId = ownerStaffId || selectInquiryOwner(await staffRosterForTriage());
    if (!ownerStaffId) throw new Error("No active inquiry owner found: Landon Pack, Landon McBride, or Bradley Cox must have an active staff account.");
    let type = inquiryTypeFromBody(input.inquiryType);
    let contactId = await findOrCreateContact({
        first_name: input.first_name,
        last_name: input.last_name,
        email: input.email,
        phone: input.phone,
        country: input.country
    });
    let organizationId = await findOrCreateOrganization(input.organization, orgKindFromInquiry(type));
    if (contactId && organizationId) {
        let link = await db("contact_organization").where({
            contact_id: contactId,
            organization_id: organizationId
        }).first();
        if (!link) {
            await db("contact_organization").insert({
                contact_id: contactId,
                organization_id: organizationId,
                role_title: emptyToNull(input.org_role),
                is_primary_contact: true
            });
        }
    }
    let now = new Date();
    let amount = input.estimated_amount ? Number(input.estimated_amount) : null;
    if (!amount) amount = null;
    let currency = emptyToNull(input.currency);
    if (amount && !currency) currency = "USD";
    if (!amount) currency = null;
    let inquiryId = await insertAndId("inquiry", {
        contact_id: contactId,
        organization_id: organizationId,
        inquiry_type: type,
        message: input.message || "No message provided.",
        source_page: normalizeSourcePage(input.source_page),
        university_program: emptyToNull(input.university_program),
        giving_range: givingRangeLabel(input.giving_range),
        estimated_amount: amount,
        currency: currency,
        consent_to_contact: true,
        consent_recorded_at: now,
        newsletter: Boolean(input.newsletter),
        submitted_at: now
    }, "inquiry_id");
    let newStatus = await statusId(input.status_name || "New") || await statusId("New");
    let prospectId = await insertAndId("prospect", {
        inquiry_id: inquiryId,
        owner_staff_id: ownerStaffId || null,
        current_status_id: newStatus,
        owner_assigned_at: ownerStaffId ? now : null
    }, "prospect_id");
    await db("status_change").insert({
        prospect_id: prospectId,
        to_status_id: newStatus,
        changed_by_staff_id: ownerStaffId || null
    });
    await savePillarsAndSupport(prospectId, input.pillars, input.supports);
    return prospectId;
}

// Find the existing inquiry page for this email so repeat submissions update it.
async function findPublicInquiryByEmail(email) {
    return getDb()("inquiry")
        .join("contact", "contact.contact_id", "inquiry.contact_id")
        .join("prospect", "prospect.inquiry_id", "inquiry.inquiry_id")
        .whereRaw("lower(contact.email) = ?", [inquiryProtection.normalizeEmail(email)])
        .select("inquiry.*", "contact.contact_id", "prospect.prospect_id")
        .orderBy("inquiry.submitted_at", "desc")
        .first();
}

// Preserve earlier messages and interests while updating the one inquiry record.
async function updateExistingPublicInquiry(existing, input) {
    let db = getDb();
    let now = new Date();
    let type = inquiryTypeFromBody(input.inquiryType);
    let contact = await db("contact").where({ contact_id: existing.contact_id }).first();
    let organizationId = input.organization
        ? await findOrCreateOrganization(input.organization, orgKindFromInquiry(type))
        : existing.organization_id;
    let amount = input.estimated_amount ? Number(input.estimated_amount) : null;
    if (!Number.isFinite(amount) || amount <= 0) amount = null;
    let currency = amount ? (emptyToNull(input.currency) || "USD") : null;

    await db("contact").where({ contact_id: existing.contact_id }).update({
        first_name: input.first_name || contact.first_name,
        last_name: input.last_name || contact.last_name,
        phone: input.phone || contact.phone,
        country: input.country || contact.country
    });
    if (organizationId) {
        let link = await db("contact_organization").where({
            contact_id: existing.contact_id,
            organization_id: organizationId
        }).first();
        if (!link) {
            await db("contact_organization").insert({
                contact_id: existing.contact_id,
                organization_id: organizationId,
                is_primary_contact: true
            });
        }
    }
    await db("inquiry").where({ inquiry_id: existing.inquiry_id }).update({
        organization_id: organizationId || null,
        inquiry_type: type,
        message: inquiryProtection.appendSubmission(existing.message, input.message || "No message provided.", now),
        source_page: normalizeSourcePage(input.source_page),
        university_program: emptyToNull(input.university_program),
        giving_range: givingRangeLabel(input.giving_range),
        estimated_amount: amount,
        currency: currency,
        consent_to_contact: true,
        consent_recorded_at: now,
        newsletter: Boolean(input.newsletter),
        submitted_at: now
    });

    let existingPillars = await db("prospect_pillar")
        .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
        .where({ "prospect_pillar.prospect_id": existing.prospect_id })
        .select("pillar.pillar_name");
    let existingSupports = await db("prospect_support")
        .join("support_type", "support_type.support_type_id", "prospect_support.support_type_id")
        .where({ "prospect_support.prospect_id": existing.prospect_id })
        .select("support_type.support_name");
    let pillars = existingPillars.map(function (row) { return row.pillar_name; }).concat(input.pillars || []);
    let supports = existingSupports.map(function (row) { return row.support_name; }).concat(input.supports || []);
    await savePillarsAndSupport(existing.prospect_id, uniqueValues(pillars), uniqueValues(supports));
    return existing.prospect_id;
}

// Handles unique values.
function uniqueValues(values) {
    let seen = {};
    return (values || []).filter(function (value) {
        let key = String(value || "").trim().toLowerCase();
        if (!key || seen[key]) return false;
        seen[key] = true;
        return true;
    });
}

// Store the exact answers from one public form submission separately from the
// current inquiry record, which combines repeat messages under the same email.
// Save each submitted message separately even when it updates an existing inquiry.
async function saveInquirySubmissionHistory(db, inquiryId, input, isReconstructed) {
    let submittedAt = input.submitted_at || new Date();
    let email = inquiryProtection.normalizeEmail(input.email);
    let submissionId = await insertAndId("inquiry_submission", {
        inquiry_id: inquiryId,
        submitted_email: email,
        first_name: String(input.first_name || "Unknown").trim().slice(0, 80),
        last_name: emptyToNull(input.last_name) ? String(input.last_name).trim().slice(0, 80) : null,
        phone: emptyToNull(input.phone) ? String(input.phone).trim().slice(0, 50) : null,
        country: emptyToNull(input.country) ? String(input.country).trim().slice(0, 100) : null,
        organization_name: emptyToNull(input.organization) ? String(input.organization).trim().slice(0, 200) : null,
        organization_role: emptyToNull(input.org_role) ? String(input.org_role).trim().slice(0, 120) : null,
        inquiry_type: inquiryTypeFromBody(input.inquiryType),
        message: String(input.message || "No message provided.").trim().slice(0, 12000),
        source_page: normalizeSourcePage(input.source_page),
        university_program: emptyToNull(input.university_program) ? String(input.university_program).trim().slice(0, 200) : null,
        giving_range: givingRangeLabel(input.giving_range),
        estimated_amount: input.estimated_amount || null,
        currency: input.currency || null,
        consent_to_contact: input.consent_to_contact !== false,
        consent_recorded_at: input.consent_recorded_at || submittedAt,
        newsletter: Boolean(input.newsletter),
        submitted_at: submittedAt,
        is_reconstructed: Boolean(isReconstructed)
    }, "inquiry_submission_id");

    for (let value of uniqueValues(input.pillars || [])) {
        let pillar = await db("pillar").where({ pillar_name: pillarLabel(value) }).first();
        if (pillar) {
            await db("inquiry_submission_pillar").insert({
                inquiry_submission_id: submissionId,
                pillar_id: pillar.pillar_id
            }).onConflict(["inquiry_submission_id", "pillar_id"]).ignore();
        }
    }
    for (let value of uniqueValues(input.supports || [])) {
        let support = await db("support_type").where({ support_name: supportLabel(value) }).first();
        if (support) {
            await db("inquiry_submission_support").insert({
                inquiry_submission_id: submissionId,
                support_type_id: support.support_type_id
            }).onConflict(["inquiry_submission_id", "support_type_id"]).ignore();
        }
    }
    return submissionId;
}

// Existing merged inquiries can only be shown as one reconstructed snapshot;
// their earlier individual checkbox and dropdown choices were not stored.
async function backfillInquirySubmissionHistory(db) {
    let existing = await db("inquiry as i")
        .join("contact as c", "c.contact_id", "i.contact_id")
        .leftJoin("organization as o", "o.organization_id", "i.organization_id")
        .leftJoin("prospect as p", "p.inquiry_id", "i.inquiry_id")
        .leftJoin("inquiry_submission as saved", "saved.inquiry_id", "i.inquiry_id")
        .whereNull("saved.inquiry_submission_id")
        .select(
            "i.*", "c.email", "c.first_name", "c.last_name", "c.phone", "c.country",
            "o.organization_name", "p.prospect_id"
        );
    for (let row of existing) {
        let pillars = [];
        let supports = [];
        if (row.prospect_id) {
            pillars = await db("prospect_pillar")
                .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
                .where({ prospect_id: row.prospect_id }).select("pillar.pillar_name");
            supports = await db("prospect_support")
                .join("support_type", "support_type.support_type_id", "prospect_support.support_type_id")
                .where({ prospect_id: row.prospect_id }).select("support_type.support_name");
        }
        await saveInquirySubmissionHistory(db, row.inquiry_id, {
            email: row.email,
            first_name: row.first_name,
            last_name: row.last_name,
            phone: row.phone,
            country: row.country,
            organization: row.organization_name,
            inquiryType: row.inquiry_type,
            message: row.message,
            source_page: row.source_page,
            university_program: row.university_program,
            giving_range: row.giving_range,
            estimated_amount: row.estimated_amount,
            currency: row.currency,
            consent_to_contact: row.consent_to_contact,
            consent_recorded_at: row.consent_recorded_at,
            newsletter: row.newsletter,
            submitted_at: row.submitted_at,
            pillars: pillars.map(function (item) { return item.pillar_name; }),
            supports: supports.map(function (item) { return item.support_name; })
        }, true);
    }
}

// sqlite insert() returns [id]. Postgres needs returning("id").
async function insertAndId(table, fields, idColumn) {
    let db = getDb();
    if (isSqlite()) {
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
    { slug: "get-involved", name: "Get Involved", view: "get-involved", path: "/get-involved" },
    { slug: "work", name: "Our Work", view: "work", path: "/work" },
    { slug: "impact", name: "Impact", view: "impact", path: "/impact" },
    { slug: "businesses", name: "Our Businesses", view: "businesses", path: "/businesses" },
    { slug: "accountability", name: "Accountability", view: "accountability", path: "/accountability" },
    { slug: "donate", name: "Donate", view: "donation", path: "/donate" },
    { slug: "contact", name: "Contact", view: "contact", path: "/contact" }
];

// Public catch-all and the new-page form both refuse these. "new" is the create form.
let RESERVED_SLUGS = ["admin", "field", "health", "css", "js", "images", "uploads", "login", "mfa", "api", "contact", "new"];

// Handles managed page.
function managedPage(slug) {
    return MANAGED_PAGES.find(function (page) {
        return page.slug === slug;
    });
}

// Handles page in menu.
function pageInMenu(row) {
    return !!(row && (row.in_menu === true || row.in_menu === 1 || row.in_menu === "1"));
}

// Handles unique page slug.
async function uniquePageSlug(name) {
    let base = pageTemplates.slugFromName(name);
    let db = getDb();
    let slug = base;
    let n = 2;
    while (n < 80) {
        if (RESERVED_SLUGS.indexOf(slug) === -1 && !managedPage(slug)) {
            let existing = await db("page").where({ page_slug: slug }).first();
            if (!existing) return slug;
        }
        slug = base + "-" + n;
        n += 1;
    }
    return base + "-" + Date.now();
}

// Loads menu pages.
async function loadMenuPages() {
    let db = getDb();
    if (!(await db.schema.hasTable("page"))) return [];
    if (!(await db.schema.hasColumn("page", "in_menu"))) return [];
    let rows = await db("page").whereNotNull("published_version_id").orderBy("page_name");
    return rows.filter(function (row) {
        return pageInMenu(row) && !managedPage(row.page_slug);
    }).map(function (row) {
        return { name: row.page_name, path: "/" + row.page_slug, slug: row.page_slug };
    });
}

// Handles page meta.
async function pageMeta(slug) {
    let builtin = managedPage(slug);
    if (builtin) return builtin;
    let page = await pageBySlug(slug);
    if (!page) return null;
    return {
        slug: page.page_slug,
        name: page.page_name,
        view: "page",
        path: "/" + page.page_slug
    };
}

// Handles starter blocks.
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
            { block_type: "stat", heading: String(app.locals.localEmployeeCount), text: "local employees" },
            { block_type: "stat", heading: "600+", text: "microloans given while the earlier small-business loan model was tested" },
            { block_type: "body", text: "These figures are SR&C program data as of November 2026. Headline results will later be calculated from approved field entries, each with an as-of date." },
            { block_type: "heading", heading: "Three ways the work happens" },
            { block_type: "pillar", heading: "Education", text: "Tuition from nursery through Form 7, the local equivalent of K–12. SR&C is an authorized provider of Church P-13 education funds. Uniforms, books, and supplies go only to families with no income. Mentoring covers academic and spiritual growth.", photo_file: "/images/education-visit.jpg", caption: "A classroom visit with students in green uniforms." },
            { block_type: "pillar", heading: "Clean water and shelter", text: "Water tanks, sinks, and sanitation at family homes. Structural repairs for widows, the elderly, and single parents, and homes reinforced against cyclones. Local crews do the building, so the work also creates jobs.", photo_file: "/images/home-construction.jpg", caption: "Local crews building a house." },
            { block_type: "pillar", heading: "Job creation", text: "About 9,000 young Solomon Islanders enter the job market each year, and only about 2,100 formal jobs are created. Most of the microloans did not last, because most borrowers had never held a job. The model now is a job first, then a business of their own.", button_label: "Our businesses", button_link: "/businesses" },
            { block_type: "cta", button_label: "Our work", button_link: "/work" },
            { block_type: "heading", heading: "How a family is included" },
            { block_type: "body", text: "Needs are found by local Church leaders, Relief Society sisters, and ministering visits. A local team in Honiara, including field officers, runs the work. Funding has come mainly from Corey and Janis Lindley in the United States, with other donors and potential Church grants. The association is widening that donor base." },
            { block_type: "cta", button_label: "About Us", button_link: "/about" }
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
    if (slug === "get-involved") {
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
    if (slug === "work") {
        return [
            { block_type: "kicker", heading: "Education, homes, water, and work" },
            { block_type: "hero", heading: "Our work starts with what a family needs.", text: "Solomon Rise and Care helps children stay in school, repairs homes, installs clean water, and hires people so they can learn a job." },
            { block_type: "heading", heading: "Program areas" },
            { block_type: "pillar", heading: "Education support", text: "Tuition from nursery through Form 7. SR&C is an authorized provider of Church P-13 funds, so school fees are channelled according to the welfare principles of The Church of Jesus Christ of Latter-day Saints. Uniforms, books, and supplies go only to families with no income. Mentoring covers academic and spiritual growth. Higher education and vocational training are supported where possible.", photo_file: "/images/education.jpg", caption: "Students in green school uniforms sitting at desks in a classroom." },
            { block_type: "pillar", heading: "Housing repair", text: "Structural repairs for widows, the elderly, and single parents. Homes are reinforced against cyclones and other disasters so families have a safe, liveable place to live.", photo_file: "/images/home-repair-before.jpg", caption: "A house with damaged corrugated metal siding and exposed framing." },
            { block_type: "pillar", heading: "Clean water and sanitation", text: "Water tanks, washing sinks, and sanitation so families have safe drinking water and a place to wash. Local crews install the stations.", photo_file: "/images/water-tank.jpg", caption: "A water tank installed beside a house." },
            { block_type: "heading", heading: "Humanitarian assistance and jobs" },
            { block_type: "body", text: "The association also extends aid during emergencies, in partnership with local Church leaders, and supports widows, the elderly, and families with disabilities." },
            { block_type: "body", text: "On the job-creation side, SR&C starts businesses it owns and hires community members so they learn to hold a job before running a business of their own. That followed an earlier round of more than 600 microloans, most of which did not last." },
            { block_type: "cta", button_label: "Our businesses", button_link: "/businesses" },
            { block_type: "cta", button_label: "Ask about the work", button_link: "/contact" }
        ];
    }
    if (slug === "impact") {
        return [
            { block_type: "hero", heading: "Impact", text: "" },
            { block_type: "heading", heading: "Results" },
            { block_type: "body", text: "No approved field entries yet. Public totals stay at zero until an admin accepts a visit." }
        ];
    }
    if (slug === "businesses") {
        return [
            { block_type: "kicker", heading: "A job first, then a business" },
            { block_type: "hero", heading: "Businesses SR&C owns, so people can learn a job", text: "Two 6-month pilots are how Solomon Rise and Care is building businesses it owns." },
            { block_type: "body", text: "The association employs local Church members on education, water, and housing projects. Most of its 600-plus microloans did not lead to lasting businesses. Many borrowers had never held a job, and some needed the money for family expenses. SR&C now helps people gain work experience before they start a business of their own." },
            { block_type: "heading", heading: "Café and shave ice shop" },
            { block_type: "body", text: "6-month pilot, not yet open. Led by the SR&C women's team. The shop is meant for local customers, not hotel guests. A location is still being chosen outside the hotels. The shop is not trading yet, so it is not self-sustaining." },
            { block_type: "heading", heading: "Farming and gardens" },
            { block_type: "body", text: "6-month pilot. This pilot will raise chickens, pigs, and crops to sell in local markets. Poultry demand is high, and one supplier currently imports all the day-old chicks. The pilot is still in planning and is not yet self-sustaining." },
            { block_type: "heading", heading: "HER Project" },
            { block_type: "body", text: "Possible pilot, not an SR&C-owned business. This idea is under discussion with World Vision. Women would make and sell reusable sanitary pads, paired with menstrual health education for girls in Makira Province. It is not a confirmed partnership." },
            { block_type: "cta", button_label: "Contact", button_link: "/contact" },
            { block_type: "cta", button_label: "Our work", button_link: "/work" }
        ];
    }
    if (slug === "accountability") {
        return [
            { block_type: "kicker", heading: "Stewardship" },
            { block_type: "hero", heading: "Stewardship & public filings", text: "Solomon Rise and Care (established 2025) is primarily funded by Orchard Charities, a 501(c)(3) in Orem, Utah. Public IRS Form 990-PF records for that funder are below." },
            { block_type: "heading", heading: "Orchard Charities disbursement ratio" },
            { block_type: "body", text: "These are the public records, not a request form. Open the IRS 990-PF on ProPublica. SR&C’s Solomon Islands registration is on About." },
            { block_type: "heading", heading: "Public filings and governance" },
            { block_type: "cta", button_label: "Open the 990-PF filings on ProPublica", button_link: "https://projects.propublica.org/nonprofits/organizations/871167341" },
            { block_type: "cta", button_label: "Registration details on About", button_link: "/about" }
        ];
    }
    if (slug === "donate") {
        return [
            { block_type: "kicker", heading: "Give with purpose" },
            { block_type: "hero", heading: "Help communities learn, earn, and grow.", text: "Your partnership can support locally led work in education, basic needs, and job creation across the Solomon Islands." },
            { block_type: "body", text: "Solomon Rise & Care works with local teams to respond to needs and create opportunities that can grow over time." },
            { block_type: "cta", button_label: "Talk with our team about giving", button_link: "/contact?type=donor" },
            { block_type: "cta", button_label: "See our accountability information", button_link: "/accountability" },
            { block_type: "heading", heading: "Where your partnership can help" },
            { block_type: "pillar", heading: "Education", text: "Help children and youth access school fees, uniforms, books, supplies, and mentoring." },
            { block_type: "pillar", heading: "Clean water and shelter", text: "Support essential water and sanitation facilities, home repairs, and safer housing for families facing hardship." },
            { block_type: "pillar", heading: "Local jobs and businesses", text: "Support a job-first approach that helps community members build work experience before starting businesses of their own." },
            { block_type: "heading", heading: "Give in a way that fits you" },
            { block_type: "pillar", heading: "Individual donors", text: "Ask our team about giving options and which current needs your support could address.", button_label: "Start a giving conversation", button_link: "/contact?type=donor" },
            { block_type: "pillar", heading: "Foundations and institutional funders", text: "Discuss a program area, reporting needs, or a proposal for a potential partnership.", button_label: "Discuss a funding partnership", button_link: "/contact?type=funder" },
            { block_type: "pillar", heading: "Businesses and other partners", text: "Explore expertise, mentoring, student projects, or in-kind support with the SR&C team.", button_label: "Explore a partnership", button_link: "/contact?type=business" },
            { block_type: "heading", heading: "Clear information for every partner" },
            { block_type: "body", text: "We want donors and partners to understand what SR&C is working on and how the work is progressing. Visit the accountability page for governance and reporting information, and contact us with questions about a specific program or giving option." },
            { block_type: "cta", button_label: "Review accountability", button_link: "/accountability" },
            { block_type: "cta", button_label: "Contact SR&C", button_link: "/contact?type=donor" }
        ];
    }
    if (slug === "contact") {
        return [
            { block_type: "kicker", heading: "Start a conversation" },
            { block_type: "hero", heading: "Contact Solomon Rise & Care", text: "Have a question, partnership idea, or offer of support? Tell us a little about it and our team will follow up." },
            { block_type: "heading", heading: "Reach the Honiara office" },
            { block_type: "body", text: "Solomon Rise and Care Association, Unit F, Ace Compound, Kukum Highway, Honiara, Solomon Islands. PO Box 739, Honiara." },
            { block_type: "body", text: "Phone: +677 715 0132 or +677 756 6868. Email: solomonriseandcare@gmail.com." },
            { block_type: "body", text: "You can also use the form. For how donations are used, see the accountability page." }
        ];
    }
    return [
        { block_type: "hero", heading: "New page", text: "" },
        { block_type: "body", text: "" }
    ];
}

// Handles first staff id.
async function firstStaffId() {
    let row = await getDb()("staff").orderBy("staff_id").first();
    return row ? row.staff_id : null;
}

// Escape less-than signs before embedding serialized data in a script element.
function jsonForScript(value) {
    return JSON.stringify(value).replace(/</g, "\\u003c");
}

// Handles builder block.
function builderBlock(block) {
    let row = presentBlock(Object.assign({}, block));
    return {
        block_type: row.block_type,
        heading: row.heading || "",
        text: row.text || "",
        photo_file: row.photo_file || "",
        photo_layout: pageTemplates.photoLayout(row.photo_layout, row.block_type),
        caption: row.caption || "",
        button_label: row.button_label || "",
        button_link: row.button_link || "",
        extra_link: row.record_type || ""
    };
}

// Read the builder JSON and keep support for drafts submitted as individual form fields.
function parseDraftBlocks(body) {
    if (body.blocks_json != null && String(body.blocks_json).trim() !== "") {
        let parsed;
        try {
            parsed = JSON.parse(body.blocks_json);
        } catch {
            return { error: "The draft could not be read." };
        }
        if (!Array.isArray(parsed)) return { error: "The draft could not be read." };
        if (parsed.length > pageMedia.MAX_BLOCKS) return { error: "Too many components on this page." };
        let blocks = [];
        for (let i = 0; i < parsed.length; i += 1) {
            let raw = parsed[i] || {};
            if (!pageTemplates.isBlockType(raw.block_type)) {
                return { error: "Unknown component." };
            }
            let photo = emptyToNull(raw.photo_file || raw.photo_file_key);
            let extra = emptyToNull(raw.extra_link || raw.record_type);
            if (photo && !pageMedia.isAllowedPhotoKey(photo)) {
                return { error: "That photo cannot be used." };
            }
            if (extra && !pageMedia.isAllowedExtraLink(extra)) {
                extra = null;
            }
            if (photo && extra) extra = null;
            blocks.push({
                block_type: raw.block_type,
                heading: raw.heading,
                text: raw.text || raw.body_text,
                photo_file: photo,
                photo_layout: photo ? pageTemplates.photoLayout(raw.photo_layout, raw.block_type) : null,
                caption: raw.caption,
                button_label: raw.button_label,
                button_link: raw.button_link,
                record_type: extra
            });
        }
        return { blocks: blocks };
    }
    let types = asList(body.block_type);
    let headings = asList(body.heading);
    let texts = asList(body.text);
    let photos = asList(body.photo_file);
    let captions = asList(body.caption);
    let buttons = asList(body.button_label);
    let links = asList(body.button_link);
    let extras = asList(body.record_type);
    let blocks = [];
    for (let i = 0; i < types.length; i += 1) {
        if (!pageTemplates.isBlockType(types[i])) continue;
        let photo = emptyToNull(photos[i]);
        if (photo && !pageMedia.isAllowedPhotoKey(photo)) photo = null;
        blocks.push({
            block_type: types[i],
            heading: headings[i],
            text: texts[i],
            photo_file: photo,
            caption: captions[i],
            button_label: buttons[i],
            button_link: links[i],
            record_type: extras[i]
        });
    }
    return { blocks: blocks };
}

// Handles page photo.
function handlePagePhoto(req, res, next) {
    pagePhotos.single("file")(req, res, function (err) {
        if (err && err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ error: "too large" });
        }
        if (err) {
            return res.status(400).json({ error: "bad file" });
        }
        next();
    });
}

// Map the draft back to stored columns and tie its block order to one page version.
function blockWriteFields(block, order, versionId) {
    let extra = block.record_type || null;
    let photo = block.photo_file || block.photo_file_key || null;
    if (!photo && extra) photo = extra;
    let layout = photo && !extra ? pageTemplates.photoLayout(block.photo_layout, block.block_type) : null;
    return {
        page_version_id: versionId,
        block_order: order,
        block_type: block.block_type,
        heading: block.heading || null,
        body_text: block.text || block.body_text || null,
        photo_file_key: photo,
        photo_layout: layout ? JSON.stringify(layout) : null,
        caption: block.caption || null,
        button_label: block.button_label || null,
        button_link: block.button_link || null
    };
}

// Handles seed managed pages.
async function seedManagedPages() {
    let db = getDb();
    let savedBy = await firstStaffId();
    if (!savedBy) return;
    for (let page of MANAGED_PAGES) {
        let existing = await db("page").where({ page_slug: page.slug }).first();
        if (existing) continue;
        let pageId = await insertAndId("page", {
            page_slug: page.slug,
            page_name: page.name,
            page_kind: "public",
            published_version_id: null
        }, "page_id");
        let now = new Date();
        let versionId = await insertAndId("page_version", {
            page_id: pageId,
            saved_by: savedBy,
            version_number: 1,
            status: "published",
            published_at: now,
            change_note: "Starter copy from the EJS page"
        }, "page_version_id");
        let order = 0;
        for (let block of starterBlocks(page.slug)) {
            order += 1;
            await db("block").insert(blockWriteFields(block, order, versionId));
        }
        await db("page").where({ page_id: pageId }).update({ published_version_id: versionId });
    }
    await db("block").where("heading", "like", "%SRCA%").update({
        heading: db.raw("replace(heading, 'SRCA', 'SR&C')")
    });
    await db("block").where("body_text", "like", "%SRCA%").update({
        body_text: db.raw("replace(body_text, 'SRCA', 'SR&C')")
    });
    // Remove outdated Impact page copy from versions saved before the map was added.
    await db("block").where("body_text", "like", "%The map itself will come later.%").update({
        body_text: db.raw("replace(body_text, 'Numbers below come from approved field visits. The map itself will come later.', 'Numbers below come from approved field visits.')")
    });
}

// Handles page by slug.
async function pageBySlug(slug) {
    return getDb()("page").where({ page_slug: slug }).first();
}

// Loads a specific saved page version, or the latest version when none is requested.
async function versionFor(page, versionNumber) {
    if (!page) return null;
    let db = getDb();
    if (versionNumber) {
        return db("page_version").where({ page_id: page.page_id, version_number: versionNumber }).first();
    }
    // Latest saved version, draft or published. Preview uses this, not the live row.
    return db("page_version").where({ page_id: page.page_id }).orderBy("version_number", "desc").first();
}

// Choose the requested historical version or the default draft for preview.
async function versionForPreview(page, queryVersion) {
    if (queryVersion == null || queryVersion === "") {
        return versionFor(page);
    }
    let n = Number(queryVersion);
    if (!Number.isInteger(n) || n < 1) return null;
    return versionFor(page, n);
}

// Handles versions for editor.
async function versionsForEditor(page) {
    if (!page) return [];
    let rows = await getDb()("page_version")
        .leftJoin("staff", "staff.staff_id", "page_version.saved_by")
        .where("page_version.page_id", page.page_id)
        .select(
            "page_version.version_number",
            "page_version.status",
            "page_version.saved_at",
            "page_version.change_note",
            "staff.first_name as saver_first_name",
            "staff.last_name as saver_last_name"
        )
        .orderBy("page_version.version_number", "desc");
    let latestNumber = rows[0] ? rows[0].version_number : null;
    return rows.map(function (row) {
        return {
            version_number: row.version_number,
            status: row.status,
            change_note: row.change_note || "",
            saved_by_name: displayName({
                first_name: row.saver_first_name,
                last_name: row.saver_last_name
            }) || "Staff",
            saved_at_label: formatStamp(row.saved_at),
            is_live: String(row.version_number) === String(page.published_version),
            is_latest: String(row.version_number) === String(latestNumber)
        };
    });
}

// Handles blocks for version.
async function blocksForVersion(version) {
    if (!version) return [];
    let rows = await getDb()("block").where({ page_version_id: version.page_version_id }).orderBy("block_order");
    return rows.map(presentBlock);
}

// Handles with published number.
async function withPublishedNumber(page) {
    if (!page) return page;
    if (page.published_version_id) {
        let version = await getDb()("page_version").where({ page_version_id: page.published_version_id }).first();
        page.published_version = version ? version.version_number : null;
    }
    return page;
}

// Handles published blocks.
async function publishedBlocks(slug) {
    let page = await pageBySlug(slug);
    if (!page || !page.published_version_id) return [];
    let version = await getDb()("page_version").where({ page_version_id: page.published_version_id }).first();
    return blocksForVersion(version);
}

// Load published content for a built-in page and render it with that page?s template.
async function renderManagedPage(slug, res, extra) {
    let meta = managedPage(slug);
    if (!meta) {
        res.status(404).send("Page not found.");
        return;
    }
    let blocks = [];
    try {
        blocks = await publishedBlocks(slug);
    } catch (err) {
        console.error(err);
    }
    if (slug === "get-involved" && blocks.length === 0) {
        blocks = starterBlocks(slug);
    }
    res.render(meta.view, Object.assign({
        blocks: blocks,
        previewNote: null,
        meta: { name: meta.name, slug: meta.slug, path: meta.path }
    }, extra || {}));
}

// Checks whether edit pages.
function canEditPages(staff) {
    return staff && (staff.role === "admin" || staff.role === "editor");
}

// Answers as soon as the web server is running. AWS can use this to tell whether it should send traffic here.
app.get("/health/live", (_req, res) => res.json({ status: "live" }));
// Checks whether the deployed server can also reach PostgreSQL.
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

// Shows the public homepage and loads totals from approved field reports.
app.get("/", async (req, res) => {
    console.log(req.hostname);
    console.log(req.url);
    let impactTotals = null;
    try {
        impactTotals = await fieldWork.publicImpactTotals(getDb());
    } catch (err) {
        console.error(err);
    }
    await renderManagedPage("home", res, { impactTotals: impactTotals });
});

// Shows SRCA's published About page.
app.get("/about", async (req, res) => {
    await renderManagedPage("about", res);
});

// Shows SRCA's programs on the published Our Work page.
app.get("/work", async (req, res) => {
    await renderManagedPage("work", res);
});

// Serve a locally stored field photo through a route that has already checked access.
function sendLocalFieldPhoto(res, key) {
    let match = String(key || "").match(/^\/uploads\/field\/([^/\\]+\.jpg)$/i);
    if (!match) return res.sendStatus(404);
    res.sendFile(match[1], { root: FIELD_UPLOAD_DIR, cacheControl: false });
}

// Returns a field photo only if its report is approved and the required photo consent is active.
app.get("/impact/photo/:photoId", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!/^[1-9]\d{0,9}$/.test(req.params.photoId) || Number(req.params.photoId) > 2147483647) {
        return res.sendStatus(404);
    }
    try {
        let photo = await getDb()("entry_photo as p")
            .join("field_entry as e", "e.entry_id", "p.entry_id")
            .where("p.photo_id", req.params.photoId)
            .andWhere("e.review_status", "approved")
            .select("p.photo_file_key", "p.has_people").first();
        if (!photo) return res.sendStatus(404);
        let consents = await getDb()("photo_consent").where({ photo_id: req.params.photoId });
        if (!fieldWork.hasActiveConsent(consents, photo.has_people)) return res.sendStatus(404);
        let key = String(photo.photo_file_key || "");
        let match = key.match(/^s3:\/\/([^/]+)\/(.+)$/);
        if (!match) return sendLocalFieldPhoto(res, key);
        if (!fieldPhotoS3 || match[1] !== FIELD_PHOTO_BUCKET) return res.sendStatus(404);
        let object = await fieldPhotoS3.send(new GetObjectCommand({ Bucket: match[1], Key: match[2] }));
        res.type("image/jpeg");
        await pipeline(object.Body, res);
    } catch (err) {
        console.error(err);
        if (!res.headersSent && !res.destroyed) res.sendStatus(503);
    }
});

// Loads approved field visits for the public impact map and visit list.
app.get("/impact", async (req, res) => {
    res.set("Cache-Control", "no-store");
    // Treat localhost as a preview even when it connects to a configured database.
    let localMapPreview = isLocalDemo() || ["localhost", "127.0.0.1", "::1"].includes(req.hostname);
    let impactTotals = {
        hasApproved: false,
        people_served: 0,
        employees: 0,
        hours_worked: 0,
        monthly_revenue: 0,
        as_of: null
    };
    let impactEntries = [];
    try {
        impactTotals = await fieldWork.publicImpactTotals(getDb());
        impactEntries = await fieldWork.publicImpactEntries(getDb());
        // Convert Solomon Islands GPS coordinates into positions on the map illustration.
        let westLongitude = 155.5;
        let eastLongitude = 168.5;
        let southLatitude = -12.5;
        let northLatitude = -5;
        impactEntries.forEach(function (entry) {
            let latitude = fieldWork.asNumber(entry.latitude);
            let longitude = fieldWork.asNumber(entry.longitude);
            if (latitude == null || longitude == null ||
                latitude < southLatitude || latitude > northLatitude ||
                longitude < westLongitude || longitude > eastLongitude) {
                entry.map_x = null;
                entry.map_y = null;
                return;
            }
            entry.map_x = ((longitude - westLongitude) / (eastLongitude - westLongitude)) * 100;
            entry.map_y = ((northLatitude - latitude) / (northLatitude - southLatitude)) * 100;
        });
    } catch (err) {
        console.error(err);
    }
    await renderManagedPage("impact", res, {
        impactTotals: impactTotals,
        impactEntries: impactEntries,
        googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || "",
        // Google provides a demo map ID for local development; production uses its own map ID.
        googleMapsMapId: process.env.GOOGLE_MAPS_MAP_ID || (localMapPreview ? "DEMO_MAP_ID" : "")
    });
});

// Shows SRCA's published business information.
app.get("/businesses", async (req, res) => {
    await renderManagedPage("businesses", res);
});

// Shows the public stewardship and governance page.
app.get("/accountability", async (req, res) => {
    await renderManagedPage("accountability", res);
});

// Shows the public donation information page.
app.get("/donate", async (req, res) => {
    await renderManagedPage("donate", res);
});

// Shows the public paths for donors and potential partners.
app.get("/get-involved", async (req, res) => {
    await renderManagedPage("get-involved", res);
});

// Opens the public inquiry form and fills in the inquiry type when a visitor follows a matching link.
app.get("/contact", async (req, res) => {
    // Keep only inquiry types that the contact form recognizes, then pass the selection to its template.
    let inquiryTypes = ["donor", "funder", "university", "business", "volunteer", "other"];
    let inquiryType = inquiryTypes.includes(req.query.type) ? req.query.type : "";
    let sent = req.session.contactSent === true;
    let contactEmailSent = req.session.contactEmailSent === true;
    let contactMerged = req.session.contactMerged === true;
    let contactError = req.session.contactError || "";
    delete req.session.contactSent;
    delete req.session.contactEmailSent;
    delete req.session.contactMerged;
    delete req.session.contactError;
    await renderManagedPage("contact", res, {
        inquiryType: inquiryType,
        sent: sent,
        contactEmailSent: contactEmailSent,
        contactMerged: contactMerged,
        contactError: contactError,
        sourcePage: contactSourcePage(req)
    });
});

// Checks the submitted form, saves the message, and links repeat inquiries by email.
app.post("/contact", async (req, res) => {
    if (req.body.company_url) {
        req.session.contactSent = true;
        req.session.contactEmailSent = false;
        return res.redirect("/contact");
    }
    try {
        let db = getDb();
        let email = (req.body.email || "").trim().toLowerCase();
        let person = namesFromBody(req.body, "first_name", "last_name", "name");
        if (!validInquiryEmail(email) || !person.first_name || req.body.consent !== "yes") {
            return res.status(400).send("Name, email, and consent are required.");
        }

        let submission = {
            first_name: person.first_name,
            last_name: person.last_name,
            email: email,
            phone: req.body.phone,
            country: req.body.country,
            organization: req.body.organization,
            inquiryType: req.body.inquiryType,
            message: req.body.message,
            source_page: normalizeSourcePage(req.body.sourcePage),
            university_program: req.body.universityProgram,
            giving_range: req.body.givingRange,
            newsletter: req.body.newsletter === "yes",
            pillars: asList(req.body.pillars),
            supports: asList(req.body.supportTypes)
        };
        let dailySlot = await inquiryProtection.reserveDailySlot(db, email, new Date(), 5);
        if (!dailySlot.allowed) {
            req.session.contactError = "For spam protection, this form accepts up to five submissions from the same email address each day. Please try again tomorrow.";
            return res.redirect(303, "/contact");
        }

        let existing = await findPublicInquiryByEmail(email);
        let prospectId;
        let wasMerged = Boolean(existing);
        if (existing) {
            prospectId = await updateExistingPublicInquiry(existing, submission);
        } else {
            prospectId = await createInquiryProspect(submission, null);
        }
        let inquiryId = existing ? existing.inquiry_id : (await db("prospect").where({ prospect_id: prospectId }).first()).inquiry_id;
        await saveInquirySubmissionHistory(db, inquiryId, submission, false);
        if (!wasMerged) {
            await applyInquiryTriage(prospectId);
        }

        let contactEmailSent = false;
        if (!wasMerged) {
            try {
                contactEmailSent = await sendMail(
                    email,
                    "We received your message",
                    "Thank you for contacting Solomon Rise & Care. We have received your message, and our team will review it and follow up using the contact details you provided.\n\nThis is an automatic confirmation. Please do not reply to this email.\n\nSolomon Rise & Care"
                );
            } catch (mailError) {
                console.error("Contact confirmation email failed:", mailError.message);
            }
        }
        req.session.contactSent = true;
        req.session.contactEmailSent = contactEmailSent;
        req.session.contactMerged = wasMerged;
        res.redirect("/contact");
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved right now.");
    }
});

// Defines lists.
async function fieldLists() {
    let db = getDb();
    let projects = await db("project").orderBy("project_name");
    let communities = await db("community").orderBy("community_name");
    communities.forEach(function (community) {
        let known = fieldWork.coordsForName(community.community_name);
        if (known && (community.latitude == null || community.longitude == null)) {
            community.latitude = known.latitude;
            community.longitude = known.longitude;
        }
    });
    return { projects: projects, communities: communities };
}

// Handles finish field login.
function finishFieldLogin(req, res, staff) {
    applySessionLength(req);
    req.session.staffId = staff.staff_id;
    req.session.pendingStaffId = null;
    res.redirect("/field");
}

// Sends the browser script that keeps the field app available when the phone goes offline.
app.get("/field/sw.js", (req, res) => {
    res.set("Service-Worker-Allowed", "/field");
    res.set("Cache-Control", "no-cache");
    res.type("js");
    res.sendFile(path.join(__dirname, "public", "sw-field.js"));
});

// Shows the field sign-in form.
app.get("/field/login", (req, res) => {
    if (req.session.staffId) {
        return res.redirect("/field");
    }
    res.render("field-login", { error: req.query.error === "1" });
});

// Checks the field worker's password and starts the authenticator step when required.
app.post("/field/login", async (req, res) => {
    let email = (req.body.email || "").trim().toLowerCase();
    let password = req.body.password || "";
    let ip = clientIp(req);
    try {
        if (await recentFailures(email, ip) >= LOGIN_LOCK_AFTER) {
            return res.redirect("/field/login?error=1");
        }
        let staff = await getDb()("staff").where({ email: email, active: true }).first();
        let passwordOk = staff && staff.password_hash && await bcrypt.compare(password, staff.password_hash);
        if (!passwordOk) {
            await recordLogin(staff ? staff.staff_id : null, "failure", ip, email);
            return res.redirect("/field/login?error=1");
        }
        setRememberFlag(req);
        if (isTestAdmin(staff)) {
            await recordLogin(staff.staff_id, "success", ip, staff.email);
            finishFieldLogin(req, res, staff);
            return;
        }
        req.session.pendingStaffId = staff.staff_id;
        return res.redirect(staff.mfa_enrolled && staff.mfa_secret ? "/field/mfa" : "/admin/mfa");
    } catch (err) {
        console.error(err);
        res.redirect("/field/login?error=1");
    }
});

// Shows the field worker the authenticator setup or code entry screen.
app.get("/field/mfa", async (req, res) => {
    if (!req.session.pendingStaffId) {
        return res.redirect("/field/login");
    }
    res.set("Cache-Control", "no-store");
    let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
    if (!staff || !staff.mfa_enrolled || !staff.mfa_secret) {
        return res.redirect("/admin/mfa");
    }
    let testCode = isLocalDemo() && staff && staff.mfa_secret ? await generate({ secret: staff.mfa_secret }) : null;
    res.render("field-mfa", { error: req.query.error === "1", testCode: testCode });
});

// Checks the authenticator code before signing the field worker in.
app.post("/field/mfa", async (req, res) => {
    let code = (req.body.code || "").trim();
    let ip = clientIp(req);
    try {
        res.set("Cache-Control", "no-store");
        if (!req.session.pendingStaffId) {
            return res.redirect("/field/login");
        }
        let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
        if (!staff || !staff.mfa_secret) {
            return res.redirect("/field/login");
        }
        if (!staff.mfa_enrolled) {
            return res.redirect("/admin/mfa");
        }
        let result = await verify({ secret: staff.mfa_secret, token: code });
        if (!result.valid) {
            await recordLogin(staff.staff_id, "failure", ip, staff.email);
            return res.render("field-mfa", {
                error: true,
                testCode: isLocalDemo() ? await generate({ secret: staff.mfa_secret }) : null
            });
        }
        await recordLogin(staff.staff_id, "success", ip, staff.email);
        finishFieldLogin(req, res, staff);
    } catch (err) {
        console.error(err);
        res.redirect("/field/login?error=1");
    }
});

// Ends the field session and returns the worker to sign-in.
app.get("/field/logout", (req, res) => {
    destroyStaffSession(req, res, "/field/login");
});

// Opens the field app for a signed-in worker.
app.get("/field", requireFieldStaff, (req, res) => {
    res.render("field", { staff: req.staff });
});

// Shows the form for recording a visit, its results, and photos.
app.get("/field/record", requireFieldStaff, async (req, res) => {
    let lists = await fieldLists();
    res.render("field-record", {
        staff: req.staff,
        projects: lists.projects,
        communities: lists.communities,
        googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || ""
    });
});

// Gives the phone current project and location choices plus review statuses for the worker's synced reports.
app.get("/field/api/bootstrap", requireFieldStaff, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let lists = await fieldLists();
    let reviews = await getDb()("field_entry")
        .where({ recorded_by: req.staff.staff_id })
        .whereNotNull("client_id")
        .select("client_id", "review_status");
    res.json({
        staff: { name: req.staff.name },
        projects: lists.projects,
        communities: lists.communities,
        reviews: reviews
    });
});

// Receives reports saved on the phone. Repeated sends reuse the same report, and conflicting edits go to staff review.
app.post("/field/api/sync", requireFieldStaff, async (req, res) => {
    try {
        let items = Array.isArray(req.body && req.body.entries) ? req.body.entries : [];
        let results = [];
        // Return a result for each client ID so the device can update its local queue.
        for (let i = 0; i < items.length; i += 1) {
            try {
                let synced = await fieldWork.syncOneEntry(getDb(), insertAndId, req.staff, items[i]);
                results.push(synced);
                if (synced && synced.status === "saved") {
                    for (const stream of entryStreams) stream.write("event: entries\ndata: {}\n\n");
                }
                if (synced && synced.status === "saved" && synced.entry_id) {
                    await audit.recordAudit(getDb(), {
                        staffId: req.staff.staff_id,
                        actionName: synced.created ? "Created entry" : "Updated entry",
                        recordType: "entry",
                        recordId: synced.entry_id
                    });
                }
            } catch (err) {
                // A uniqueness error may mean a retry raced with an earlier request.
                if (String(err && err.message).indexOf("UNIQUE") !== -1 || err.code === "23505") {
                    let existing = await getDb()("field_entry").where({ client_id: items[i].client_id }).first();
                    results.push({
                        client_id: items[i].client_id,
                        entry_id: existing && existing.entry_id,
                        status: "saved"
                    });
                } else {
                    throw err;
                }
            }
        }
        res.json({ results: results });
    } catch (err) {
        console.error(err);
        res.status(503).json({ error: "not saved" });
    }
});

// Accepts a report photo from the field app and checks the related report and consent details.
app.post("/field/api/photos", requireFieldStaff, function (req, res, next) {
    fieldPhotos.single("file")(req, res, function (err) {
        if (err && err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ error: "too large" });
        }
        if (err) {
            return res.status(400).json({ error: "invalid photo" });
        }
        next();
    });
}, async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "missing file" });
        }
        let clientId = req.body.client_id;
        // The visit ID and photo order let an upload retry reuse the same photo slot.
        let order = fieldWork.asNumber(req.body.photo_order) || 1;
        let entry = await getDb()("field_entry").where({ client_id: clientId }).first();
        if (!entry) {
            fs.unlink(req.file.path, function () {});
            return res.status(404).json({ error: "missing entry" });
        }
        let metas = fieldWork.parseJson(entry.photo_json, []);
        let meta = metas.find(function (row) {
            return Number(row.photo_order) === order;
        }) || metas[order - 1] || {};
        let consentRecords = Array.isArray(meta.consent_records) ? meta.consent_records : [];
        if (!consentRecords.length && meta.person_first_name) {
            consentRecords = [{
                person_first_name: meta.person_first_name,
                consent_date: meta.consent_date,
                is_child: meta.is_child,
                guardian_first_name: meta.guardian_first_name
            }];
        }
        consentRecords = consentRecords.map(function (record) {
            return {
                person_first_name: String(record && record.person_first_name || "").trim(),
                consent_date: record && record.consent_date,
                is_child: record && record.is_child,
                guardian_first_name: String(record && record.guardian_first_name || "").trim()
            };
        });
        let hasPeople = meta.has_people === undefined ? true : meta.has_people;
        let consentFormsConfirmed = meta.consent_forms_confirmed === true
            || meta.consent_recorded === true || meta.consent_ok === true;
        if (typeof hasPeople !== "boolean"
            || (hasPeople && (!consentFormsConfirmed || !consentRecords.length))
            || (!hasPeople && consentRecords.length > 0)
            || consentRecords.some(function (record) {
            return !record.person_first_name || record.person_first_name.length > 80
                || typeof record.is_child !== "boolean" || record.guardian_first_name.length > 80
                || !validConsentDate(record.consent_date)
                || (record.is_child && !record.guardian_first_name);
        })) {
            fs.unlink(req.file.path, function () {});
            return res.status(400).json({ error: "need consent" });
        }
        let priorPhoto = await getDb()("entry_photo").where({ entry_id: entry.entry_id, photo_order: order }).first();
        if (priorPhoto) {
            fs.unlink(req.file.path, function () {});
            return res.json({ ok: true, photo_id: priorPhoto.photo_id });
        }
        let ext = ".jpg";
        let stored = entry.entry_id + "-" + order + "-" + randomBytes(8).toString("hex") + ext;
        let dest = path.join(FIELD_UPLOAD_DIR, stored);
        let photoKey;
        if (fieldPhotoS3) {
            let objectKey = "uploads/field/" + stored;
            await fieldPhotoS3.send(new PutObjectCommand({
                Bucket: FIELD_PHOTO_BUCKET,
                Key: objectKey,
                Body: fs.createReadStream(req.file.path),
                ContentType: "image/jpeg"
            }));
            photoKey = "s3://" + FIELD_PHOTO_BUCKET + "/" + objectKey;
            fs.unlink(req.file.path, function () {});
        } else {
            fs.renameSync(req.file.path, dest);
            photoKey = "/uploads/field/" + stored;
        }
        let photoId = await getDb().transaction(async function (trx) {
            let [photo] = await trx("entry_photo").insert({
                entry_id: entry.entry_id,
                photo_order: order,
                photo_file_key: photoKey,
                has_people: hasPeople
            }).returning("photo_id");
            if (consentRecords.length) {
                await trx("photo_consent").insert(consentRecords.map(function (record) {
                    return {
                        photo_id: photo.photo_id,
                        person_first_name: record.person_first_name,
                        consent_date: record.consent_date,
                        is_child: record.is_child,
                        guardian_first_name: record.is_child ? record.guardian_first_name : null
                    };
                }));
            }
            return photo.photo_id;
        });
        res.json({ ok: true, photo_id: photoId });
    } catch (err) {
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            fs.unlink(req.file.path, function () {});
        }
        console.error(err);
        res.status(503).json({ error: "not saved" });
    }
});

// Shows staff sign-in or directs someone already signed in to the dashboard or field app for their role.
app.get("/admin", async (req, res) => {
    if (req.session.staffId) {
        let staff = await loadStaff(req.session.staffId);
        if (staff && staff.role === "field") {
            return res.redirect("/field");
        }
        if (staff) {
            return res.redirect("/admin/prospects");
        }
    }
    res.render("admin", { error: req.query.error === "1", localDemo: isLocalDemo() });
});

// Checks the staff email and password before the authenticator step.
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
            await recordLogin(staff ? staff.staff_id : null, "failure", ip, email);
            return res.redirect("/admin?error=1");
        }
        if (staff.role === "field") {
            return res.redirect("/field/login");
        }
        if (isTestAdmin(staff)) {
            setRememberFlag(req);
            await recordLogin(staff.staff_id, "success", ip, staff.email);
            applySessionLength(req);
            req.session.staffId = staff.staff_id;
            req.session.pendingStaffId = null;
            return res.redirect("/admin/prospects");
        }
        // Password is good. Do not set staffId yet — they still need the app code.
        setRememberFlag(req);
        req.session.pendingStaffId = staff.staff_id;
        res.redirect("/admin/mfa");
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

// Shows a setup key for first-time enrollment or prompts for an authenticator code.
app.get("/admin/mfa", async (req, res) => {
    if (!req.session.pendingStaffId) {
        return res.redirect("/admin");
    }
    try {
        res.set("Cache-Control", "no-store");
        let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
        if (!staff) {
            return res.redirect("/admin");
        }
        let setupSecret = null;
        if (!staff.mfa_enrolled || !staff.mfa_secret) {
            if (!staff.mfa_secret) {
                // TOTP secret. The phone app turns this into a new 6-digit code every 30 seconds.
                let secret = generateSecret();
                await getDb()("staff").where({ staff_id: staff.staff_id }).update({
                    mfa_secret: secret,
                    mfa_enrolled: false
                });
                staff.mfa_secret = secret;
                staff.mfa_enrolled = false;
            }
            setupSecret = staff.mfa_secret;
        }
        let testCode = isLocalDemo() && staff.mfa_secret ? await generate({ secret: staff.mfa_secret }) : null;
        res.render("admin-mfa", { error: false, setupSecret: setupSecret, staffEmail: staff.email, testCode: testCode });
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

// Verifies the authenticator code before opening the staff dashboard.
app.post("/admin/mfa", async (req, res) => {
    let code = (req.body.code || "").trim();
    let ip = clientIp(req);
    try {
        res.set("Cache-Control", "no-store");
        if (!req.session.pendingStaffId) {
            return res.redirect("/admin");
        }
        let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
        if (!staff || !staff.mfa_secret) {
            return res.redirect("/admin");
        }
        let result = await verify({ secret: staff.mfa_secret, token: code });
        if (!result.valid) {
            await recordLogin(staff.staff_id, "failure", ip, staff.email);
            return res.render("admin-mfa", {
                error: true,
                setupSecret: !staff.mfa_enrolled || !staff.mfa_secret ? staff.mfa_secret : null,
                staffEmail: staff.email,
                testCode: isLocalDemo() ? await generate({ secret: staff.mfa_secret }) : null
            });
        }
        await getDb()("staff").where({ staff_id: staff.staff_id }).update({ mfa_enrolled: true });
        await recordLogin(staff.staff_id, "success", ip, staff.email);
        applySessionLength(req);
        req.session.staffId = staff.staff_id;
        req.session.pendingStaffId = null;
        res.redirect(staff.role === "field" ? "/field" : "/admin/prospects");
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

// Ends the dashboard session and returns to staff sign-in.
app.get("/admin/logout", (req, res) => {
    destroyStaffSession(req, res, "/admin");
});

// Loads entry.
async function loadEntry(id) {
    let db = getDb();
    let entry = await db("field_entry as e")
        .leftJoin("project as p", "p.project_id", "e.project_id")
        .leftJoin("community as c", "c.community_id", "e.community_id")
        .leftJoin("staff as rec", "rec.staff_id", "e.recorded_by")
        .leftJoin("staff as rev", "rev.staff_id", "e.reviewed_by")
        .where("e.entry_id", id)
        .select(
            "e.*",
            "p.project_name",
            "p.project_kind",
            "c.community_name",
            "rec.first_name as rec_first",
            "rec.last_name as rec_last",
            "rev.first_name as rev_first",
            "rev.last_name as rev_last"
        )
        .first();
    if (!entry) return null;
    entry.project_name = entry.project_name || entry.reported_project;
    entry.community_name = entry.community_name || entry.reported_place;
    entry.recorder_name = displayName({ first_name: entry.rec_first, last_name: entry.rec_last });
    entry.reviewer_name = displayName({ first_name: entry.rev_first, last_name: entry.rev_last });
    return entry;
}

// Send /admin/records addresses to the shared forms for entries, conflicts, partners, and newsletters.
app.use("/admin/records", require("./src/dashboard-crud").router(getDb, requireStaff));
// Lets authorized staff add a photo to an existing field report from the edit form.
app.post("/admin/records/entries/:id/photos", requireStaff, requireRole("admin", "editor"), function (req, res, next) {
    if (!/^[1-9]\d{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647) return res.sendStatus(404);
    fieldPhotos.single("file")(req, res, function (err) {
        if (err) {
            let errorCode = err.code === "LIMIT_FILE_SIZE" ? "large" : "invalid";
            return res.redirect(303, "/admin/records/entries/" + req.params.id + "/edit?photoError=" + errorCode + "#add-entry-photo");
        }
        next();
    });
}, async (req, res) => {
    let entryId = Number(req.params.id);
    let editUrl = "/admin/records/entries/" + entryId + "/edit";
    try {
        if (!req.file) return res.redirect(303, editUrl + "?photoError=missing#add-entry-photo");
        if (!["yes", "no"].includes(req.body.has_people)) {
            fs.unlink(req.file.path, function () {});
            return res.redirect(303, editUrl + "?photoError=people#add-entry-photo");
        }
        let entry = await loadEntry(entryId);
        if (!entry) {
            fs.unlink(req.file.path, function () {});
            return res.sendStatus(404);
        }
        let db = getDb();
        let lastPhoto = await db("entry_photo").where({ entry_id: entryId }).orderBy("photo_order", "desc").first();
        let order = Number(lastPhoto && lastPhoto.photo_order || 0) + 1;
        let stored = entryId + "-" + order + "-" + randomBytes(8).toString("hex") + ".jpg";
        let photoKey;
        if (fieldPhotoS3) {
            let objectKey = "uploads/field/" + stored;
            await fieldPhotoS3.send(new PutObjectCommand({
                Bucket: FIELD_PHOTO_BUCKET,
                Key: objectKey,
                Body: fs.createReadStream(req.file.path),
                ContentType: "image/jpeg"
            }));
            photoKey = "s3://" + FIELD_PHOTO_BUCKET + "/" + objectKey;
            fs.unlink(req.file.path, function () {});
        } else {
            let dest = path.join(FIELD_UPLOAD_DIR, stored);
            fs.renameSync(req.file.path, dest);
            photoKey = "/uploads/field/" + stored;
        }
        await db("entry_photo").insert({
            entry_id: entryId,
            photo_order: order,
            photo_file_key: photoKey,
            has_people: req.body.has_people === "yes"
        });
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Added entry photo",
            recordType: "entry",
            recordId: entryId,
            details: req.body.has_people === "yes" ? "People are shown; photo consent must be recorded before public use." : "No people are shown."
        });
        res.redirect(303, editUrl + "?photoAdded=1#photo-crops");
    } catch (err) {
        if (req.file && req.file.path && fs.existsSync(req.file.path)) fs.unlink(req.file.path, function () {});
        console.error("Could not add admin entry photo:", err && err.name);
        res.redirect(303, editUrl + "?photoError=upload#add-entry-photo");
    }
});

// Removes the selected photo from the report and tries to clean up its stored file.
app.post("/admin/records/entries/:id/photos/:photoId/delete", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let entryId = req.params.id;
    let photoId = req.params.photoId;
    let editUrl = "/admin/records/entries/" + entryId + "/edit";
    if (!/^[1-9]\d{0,9}$/.test(entryId) || Number(entryId) > 2147483647
        || !/^[1-9]\d{0,9}$/.test(photoId) || Number(photoId) > 2147483647) {
        return res.sendStatus(404);
    }
    let db = getDb();
    try {
        let photo = await db("entry_photo").where({ entry_id: entryId, photo_id: photoId }).first();
        if (!photo) return res.sendStatus(404);
        await db.transaction(async function (trx) {
            await trx("photo_consent").where({ photo_id: photoId }).del();
            await trx("entry_photo").where({ entry_id: entryId, photo_id: photoId }).del();
        });

        // Removing the database reference hides the photo immediately; storage cleanup is best effort.
        let cleanupWarning = false;
        let s3Match = String(photo.photo_file_key || "").match(/^s3:\/\/([^/]+)\/(.+)$/);
        let localMatch = String(photo.photo_file_key || "").match(/^\/uploads\/field\/([^/\\]+\.jpg)$/i);
        try {
            if (s3Match && fieldPhotoS3 && s3Match[1] === FIELD_PHOTO_BUCKET) {
                await fieldPhotoS3.send(new DeleteObjectCommand({ Bucket: s3Match[1], Key: s3Match[2] }));
            } else if (localMatch) {
                await fs.promises.unlink(path.join(FIELD_UPLOAD_DIR, localMatch[1])).catch(function (err) {
                    if (err.code !== "ENOENT") throw err;
                });
            } else if (s3Match) {
                cleanupWarning = true;
            }
        } catch (err) {
            cleanupWarning = true;
            console.error("Could not delete stored entry photo:", err && err.name);
        }
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Deleted entry photo",
            recordType: "entry",
            recordId: entryId,
            details: "Removed photo " + photoId + " and its consent records."
        });
        res.redirect(303, editUrl + "?photoDeleted=1" + (cleanupWarning ? "&photoDeleteWarning=1" : "") + "#add-entry-photo");
    } catch (err) {
        console.error("Could not remove admin entry photo:", err && err.name);
        res.redirect(303, editUrl + "?photoDeleteError=1#photo-crops");
    }
});
// Lists field reports for administrators and editors, with review filters.
// Push committed field changes to open admin lists; polling also covers other instances.
app.get("/admin/entries/events", requireStaff, requireRole("admin", "editor"), (req, res) => {
    res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no"
    });
    res.flushHeaders();
    entryStreams.add(res);
    res.write("event: ready\ndata: {}\n\n");
    const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 25000);
    // Reconnect periodically so role/session checks run again.
    const expiry = setTimeout(() => res.end(), 60000);
    res.on("close", () => {
        clearInterval(heartbeat);
        clearTimeout(expiry);
        entryStreams.delete(res);
    });
});

app.get("/admin/entries", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let query = db("field_entry as e")
        .leftJoin("project as p", "p.project_id", "e.project_id")
        .leftJoin("community as c", "c.community_id", "e.community_id")
        .leftJoin("staff as rec", "rec.staff_id", "e.recorded_by");
    if (req.query.status) {
        query = query.where("e.review_status", req.query.status);
    }
    let countRow = await query.clone()
        .count({ total: "e.entry_id" })
        .max({ latest_entry_id: "e.entry_id" })
        .first();
    let total = Number(countRow && countRow.total) || 0;
    let latestEntryId = Number(countRow && countRow.latest_entry_id) || 0;
    if (req.query.check === "1") {
        res.set("Cache-Control", "no-store");
        return res.json({ total: total, latest_entry_id: latestEntryId });
    }
    let pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    let page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
    let entries = await query.clone().select(
            "e.entry_id",
            "e.entry_date",
            "e.people_served",
            "e.hours_worked",
            "e.monthly_revenue",
            "e.review_status",
            "p.project_name",
            "c.community_name",
            "e.reported_project",
            "e.reported_place",
            "rec.first_name as rec_first",
            "rec.last_name as rec_last"
        )
        .orderBy("e.entry_date", "desc")
        .orderBy("e.entry_id", "desc")
        .limit(PAGE_SIZE)
        .offset((page - 1) * PAGE_SIZE);
    entries.forEach(function (row) {
        row.project_name = row.project_name || row.reported_project;
        row.community_name = row.community_name || row.reported_place;
        row.recorder_name = displayName({ first_name: row.rec_first, last_name: row.rec_last });
    });
    let done = req.session.entryReviewDone || "";
    delete req.session.entryReviewDone;
    res.set("Cache-Control", "no-store");
    res.render("admin-entries", {
        staff: req.staff,
        entries: entries,
        query: req.query,
        done: done,
        total: total,
        page: page,
        pages: pages,
        pageSize: PAGE_SIZE,
        latestEntryId: latestEntryId
    });
});

// Shows one field report with its photos and review information.
app.get("/admin/entries/:id", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let entry = await loadEntry(req.params.id);
    if (!entry) return res.status(404).send("Entry not found.");
    let photos = await getDb()("entry_photo").where({ entry_id: entry.entry_id }).orderBy("photo_order");
    let consents = await getDb()("photo_consent").whereIn("photo_id", photos.map(function (row) { return row.photo_id; }).concat([0]));
    photos.forEach(function (photo) {
        photo.url = "/admin/entries/" + entry.entry_id + "/photos/" + photo.photo_id;
        let names = consents.filter(function (row) { return String(row.photo_id) === String(photo.photo_id); });
        photo.consents = names;
    });
    entry.story_consents = await getDb()("story_consent").where({ entry_id: entry.entry_id });
    if (!req.session.consentToken) req.session.consentToken = randomBytes(24).toString("hex");
    res.set("Cache-Control", "no-store");
    res.render("admin-entry", {
        staff: req.staff,
        entry: entry,
        photos: photos,
        consentToken: req.session.consentToken,
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
        highlightError: req.query.error || "",
        auditHistory: await audit.loadRecordHistory(getDb(), "entry", entry.entry_id, formatStamp)
    });
});

// Check the calendar date by parsing and converting it back to the original format.
function validConsentDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    let date = new Date(value);
    return !Number.isNaN(date.valueOf()) && fieldWork.asDate(date) === value
        && value <= fieldWork.asDate(new Date()) && value >= "0001-01-01";
}

// Records or withdraws permission to use a photo or story publicly.
app.post("/admin/entries/:id/consent", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (!req.session.consentToken || req.body.consent_token !== req.session.consentToken) return res.sendStatus(403);
    let db = getDb();
    let entry = await loadEntry(req.params.id);
    if (!entry) return res.sendStatus(404);
    let isPhoto = req.body.kind === "photo";
    if (!isPhoto && req.body.kind !== "story") return res.sendStatus(400);
    let table = isPhoto ? "photo_consent" : "story_consent";
    let item = { entry_id: entry.entry_id };
    if (isPhoto) {
        if (!/^[1-9]\d{0,9}$/.test(req.body.photo_id) || Number(req.body.photo_id) > 2147483647) return res.sendStatus(400);
        let photo = await db("entry_photo").where({ entry_id: entry.entry_id, photo_id: req.body.photo_id }).first();
        if (!photo) return res.sendStatus(404);
        item = { photo_id: photo.photo_id };
    }
    let action = req.body.action;
    if (action === "withdraw") {
        let changed = await db(table).where(item).whereNull("consent_withdrawn_at").update({ consent_withdrawn_at: db.fn.now() });
        if (!changed) return res.status(409).send("No active consent to withdraw.");
    } else if (action === "record") {
        if (await db(table).where(item).whereNotNull("consent_withdrawn_at").first()) {
            return res.status(409).send("Consent has been withdrawn for this item.");
        }
        let name = String(req.body.person_name || "").trim();
        let guardian = String(req.body.guardian_name || "").trim();
        let child = req.body.is_child === "yes";
        if (!name || name.length > 80 || guardian.length > 80 || (child && !guardian)
            || !["yes", "no"].includes(req.body.is_child) || !validConsentDate(req.body.consent_date)
            || req.body.confirmed !== "yes") {
            return res.status(400).send("Enter the name, valid consent date, and confirmation. A child needs a consenting guardian.");
        }
        await db(table).insert(Object.assign(item, {
            person_first_name: name, consent_date: req.body.consent_date,
            is_child: child, guardian_first_name: child ? guardian : null
        }));
    } else {
        return res.sendStatus(400);
    }
    await audit.recordAudit(db, {
        staffId: req.staff.staff_id,
        actionName: (action === "withdraw" ? "Withdrew " : "Recorded ") + req.body.kind + " consent",
        recordType: "entry",
        recordId: entry.entry_id
    });
    res.redirect(303, "/admin/entries/" + entry.entry_id);
});

// Collect the entry details used to draft the public Impact highlight.
function highlightFactsFromEntry(entry) {
    let revenue = entry.monthly_revenue == null || entry.monthly_revenue === ""
        ? ""
        : ((entry.currency || "") + " " + entry.monthly_revenue).trim();
    return {
        project_name: entry.project_name,
        project_kind: entry.project_kind,
        place: entry.community_name || "",
        people_served: entry.people_served,
        employees: entry.employees,
        hours_worked: entry.hours_worked,
        monthly_revenue: revenue,
        note: entry.note,
        story_text: entry.story_text
    };
}

// Asks Gemini for draft public copy based on one field report for staff review.
app.post("/admin/entries/:id/draft-highlight", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let entry = await loadEntry(req.params.id);
    if (!entry) return res.status(404).send("Entry not found.");
    if (!process.env.GEMINI_API_KEY) {
        return res.redirect("/admin/entries/" + req.params.id + "?error=nokey");
    }
    try {
        let drafted = await impactHighlight.draftImpactHighlight({
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_MODEL,
            entry: highlightFactsFromEntry(entry)
        });
        await getDb()("field_entry").where({ entry_id: entry.entry_id }).update({
            public_highlight: drafted.highlight
        });
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Drafted highlight",
            recordType: "entry",
            recordId: entry.entry_id
        });
        res.redirect("/admin/entries/" + req.params.id);
    } catch (err) {
        console.error("Impact highlight draft failed", err && err.code, err && err.status, err && err.detail || err);
        res.redirect("/admin/entries/" + req.params.id + "?error=draft");
    }
});

// Saves the highlight text staff have reviewed.
app.post("/admin/entries/:id/save-highlight", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let entry = await loadEntry(req.params.id);
    if (!entry) return res.status(404).send("Entry not found.");
    let highlight = String(req.body.public_highlight || "").trim().slice(0, 800);
    await getDb()("field_entry").where({ entry_id: entry.entry_id }).update({
        public_highlight: highlight || null
    });
    await audit.recordAudit(getDb(), {
        staffId: req.staff.staff_id,
        actionName: "Saved highlight",
        recordType: "entry",
        recordId: entry.entry_id
    });
    res.redirect("/admin/entries/" + req.params.id);
});

// Lets authorized staff preview a photo attached to this report.
app.get("/admin/entries/:id/photos/:photoId", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let photo = await getDb()("entry_photo")
            .where({ entry_id: req.params.id, photo_id: req.params.photoId })
            .first();
        if (!photo) return res.sendStatus(404);
        if (String(photo.photo_file_key || "").startsWith("s3://")) {
            return redirectToFieldPhoto(res, photo.photo_file_key);
        }
        res.set("Cache-Control", "no-store");
        return sendLocalFieldPhoto(res, photo.photo_file_key);
    } catch (err) {
        console.error(err);
        res.sendStatus(503);
    }
});

// Records the review decision and determines whether the report can count toward public results.
app.post("/admin/entries/:id/review", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let status = req.body.review_status;
    if (status !== "approved" && status !== "rejected") {
        return res.redirect("/admin/entries/" + req.params.id);
    }
    if (status === "approved") {
        let open = await getDb()("field_conflict").where({ status: "open" }).andWhere(function () {
            this.where("left_entry_id", req.params.id).orWhere("right_entry_id", req.params.id);
        }).first();
        if (open) {
            return res.redirect("/admin/conflicts/" + open.conflict_id);
        }
    }
    await getDb()("field_entry").where({ entry_id: req.params.id }).update({
        review_status: status,
        reviewed_by: req.staff.staff_id,
        reviewed_at: new Date()
    });
    await audit.recordAudit(getDb(), {
        staffId: req.staff.staff_id,
        actionName: status === "approved" ? "Approved entry" : "Rejected entry",
        recordType: "entry",
        recordId: req.params.id
    });
    req.session.entryReviewDone = status;
    res.redirect("/admin/entries");
});

// Lists field reports whose competing edits need staff attention.
app.get("/admin/conflicts", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let rows = await getDb()("field_conflict as f")
        .leftJoin("project as p", "p.project_id", "f.project_id")
        .leftJoin("community as c", "c.community_id", "f.community_id")
        .where("f.status", "open")
        .select("f.conflict_id", "f.entry_date", "f.status", "p.project_name", "c.community_name")
        .orderBy("f.conflict_id", "desc");
    res.render("admin-conflicts", { staff: req.staff, conflicts: rows });
});

// Shows the two saved versions for comparison.
app.get("/admin/conflicts/:id", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let conflict = await getDb()("field_conflict as f")
        .leftJoin("project as p", "p.project_id", "f.project_id")
        .leftJoin("community as c", "c.community_id", "f.community_id")
        .where("f.conflict_id", req.params.id)
        .select("f.*", "p.project_name", "c.community_name")
        .first();
    if (!conflict) return res.status(404).send("Conflict not found.");
    let left = fieldWork.parseJson(conflict.left_json, {});
    let right = fieldWork.parseJson(conflict.right_json, {});
    res.render("admin-conflict", {
        staff: req.staff,
        conflict: conflict,
        left: left,
        right: right,
        fields: ["people_served", "employees", "hours_worked", "monthly_revenue", "note"],
        auditHistory: await audit.loadRecordHistory(getDb(), "conflict", conflict.conflict_id, formatStamp)
    });
});

// Applies the staff member's decision and records which version was kept.
app.post("/admin/conflicts/:id/resolve", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let conflict = await db("field_conflict").where({ conflict_id: req.params.id }).first();
    if (!conflict) return res.status(404).send("Conflict not found.");
    let left = await db("field_entry").where({ entry_id: conflict.left_entry_id }).first();
    let right = await db("field_entry").where({ entry_id: conflict.right_entry_id }).first();
    let choice = req.body.action || req.body.choice || "merge";
    if (Array.isArray(choice)) {
        choice = choice[choice.length - 1];
    }
    let keepId = left.entry_id;
    let dropId = right.entry_id;
    if (choice === "right") {
        keepId = right.entry_id;
        dropId = left.entry_id;
    }
    if (choice === "merge") {
        let fields = ["people_served", "employees", "hours_worked", "monthly_revenue", "note"];
        let updates = {};
        let leftSnap = fieldWork.parseJson(conflict.left_json, left);
        let rightSnap = fieldWork.parseJson(conflict.right_json, right);
        let keep = req.body.keep || {};
        let merge = req.body.merge || {};
        fields.forEach(function (field) {
            let custom = merge[field];
            if (custom != null && String(custom).trim() !== "") {
                updates[field] = field === "note" ? String(custom).trim() : fieldWork.asNumber(custom);
                return;
            }
            updates[field] = keep[field] === "keep_right" ? rightSnap[field] : leftSnap[field];
        });
        if (updates.monthly_revenue != null && !left.currency && !right.currency) {
            updates.currency = "SBD";
        } else if (updates.monthly_revenue != null) {
            updates.currency = left.currency || right.currency || "SBD";
        }
        await db("field_entry").where({ entry_id: keepId }).update(updates);
    }
    await db("field_entry").where({ entry_id: dropId }).update({
        review_status: "rejected",
        reviewed_by: req.staff.staff_id,
        reviewed_at: new Date()
    });
    await db("field_conflict").where({ conflict_id: conflict.conflict_id }).update({
        status: "resolved",
        resolved_entry_id: keepId,
        resolved_by: req.staff.staff_id,
        resolved_at: new Date()
    });
    await audit.recordAudit(db, {
        staffId: req.staff.staff_id,
        actionName: "Resolved conflict",
        recordType: "conflict",
        recordId: conflict.conflict_id,
        details: "Kept entry " + keepId
    });
    res.redirect("/admin/entries/" + keepId);
});

// Lets administrators upload an image and returns the address the editor saves with the page.
app.post("/admin/media", requireStaff, requireRole("admin"), handlePagePhoto, async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "missing file" });
        }
        if (!pageMedia.isAllowedMime(req.file.mimetype)) {
            return res.status(400).json({ error: "bad file" });
        }
        let stored = pageMedia.storedName(req.file.mimetype);
        let fileKey = "/uploads/pages/" + stored;
        if (sharedPagePhotos) await sharedPagePhotos.put(fileKey, req.file.buffer, req.file.mimetype);
        await insertAndId("site_media", {
            file_key: fileKey,
            original_name: (req.file.originalname || stored).slice(0, 200),
            mime_type: req.file.mimetype,
            byte_size: req.file.size,
            file_data: sharedPagePhotos ? null : req.file.buffer,
            stored_in_s3: Boolean(sharedPagePhotos),
            uploaded_by: req.staff.staff_id
        }, "site_media_id");
        res.json({ ok: true, file_key: fileKey, original_name: req.file.originalname || stored });
    } catch (err) {
        console.error(err);
        res.status(503).json({ error: "not saved" });
    }
});

// Lists public pages and their publishing status for administrators.
app.get("/admin/pages", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let rows = await getDb()("page").orderBy("page_name");
        for (let i = 0; i < rows.length; i += 1) {
            rows[i] = await withPublishedNumber(rows[i]);
            rows[i].in_menu = pageInMenu(rows[i]);
            rows[i].canDelete = !managedPage(rows[i].page_slug);
        }
        res.render("admin-pages", {
            staff: req.staff,
            pages: rows,
            canEdit: canEditPages(req.staff),
            saved: req.query.saved === "1",
            published: req.query.published === "1",
            created: req.query.created === "1",
            deleted: req.query.deleted === "1"
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("Pages could not be loaded.");
    }
});

// Shows the form for naming a page and picking its starter layout.
app.get("/admin/pages/new", requireStaff, requireRole("admin"), (req, res) => {
    res.render("admin-page-new", {
        staff: req.staff,
        error: "",
        name: "",
        inMenu: false,
        template: "blank",
        templates: pageTemplates.TEMPLATES
    });
});

// Creates a page and publishes its starter content.
app.post("/admin/pages/new", requireStaff, requireRole("admin"), async (req, res) => {
    let name = (req.body.name || "").trim();
    let template = (req.body.template || "blank").trim();
    let inMenu = req.body.in_menu === "yes";
    // Shows.
    function show(error) {
        res.status(400).render("admin-page-new", {
            staff: req.staff,
            error: error,
            name: name,
            inMenu: inMenu,
            template: template,
            templates: pageTemplates.TEMPLATES
        });
    }
    if (!name) return show("Enter a page name.");
    try {
        let db = getDb();
        let slug = await uniquePageSlug(name);
        let pageId = await insertAndId("page", {
            page_slug: slug,
            page_name: name,
            page_kind: "public",
            published_version_id: null,
            in_menu: inMenu
        }, "page_id");
        let versionId = await insertAndId("page_version", {
            page_id: pageId,
            saved_by: req.staff.staff_id,
            version_number: 1,
            status: "published",
            published_at: new Date(),
            change_note: "New page"
        }, "page_version_id");
        let starter = pageTemplates.blocksForTemplate(template, { name: name });
        for (let i = 0; i < starter.length; i += 1) {
            await db("block").insert(blockWriteFields(starter[i], i + 1, versionId));
        }
        await db("page").where({ page_id: pageId }).update({ published_version_id: versionId });
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Created page",
            recordType: "page",
            recordId: pageId,
            details: name
        });
        res.redirect("/admin/pages/" + slug);
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be created.");
    }
});

// Shows a saved version to an administrator before it goes live.
app.get("/admin/pages/:slug/preview", requireStaff, requireRole("admin"), async (req, res) => {
    let builtin = managedPage(req.params.slug);
    let meta = builtin || await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        let version = await versionForPreview(page, req.query.version);
        if (!version) return res.status(404).send("Version not found.");
        let blocks = await blocksForVersion(version);
        res.locals.previewSlug = meta.slug;
        let locals = {
            blocks: blocks,
            previewNote: "Draft. Not live yet.",
            meta: { name: meta.name, slug: meta.slug, path: meta.path },
            inquiryType: "",
            sent: false
        };
        res.render(builtin ? builtin.view : "page", locals);
    } catch (err) {
        console.error(err);
        res.status(503).send("The preview could not be loaded.");
    }
});

// Opens the page editor with saved content, media choices, and version history.
app.get("/admin/pages/:slug", requireStaff, requireRole("admin"), async (req, res) => {
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await withPublishedNumber(await pageBySlug(meta.slug));
        if (!page) return res.status(404).send("Page not found.");
        page.in_menu = pageInMenu(page);
        let version = await versionFor(page);
        let blocks = await blocksForVersion(version);
        let versions = await versionsForEditor(page);
        let media = [];
        if (await getDb().schema.hasTable("site_media")) {
            media = await getDb()("site_media").select("file_key", "original_name")
                .orderBy("uploaded_at", "desc").limit(40);
        }
        res.render("admin-page-edit", {
            staff: req.staff,
            meta: meta,
            page: page,
            blocks: blocks,
            versions: versions,
            media: media,
            builderData: jsonForScript(blocks.map(builderBlock)),
            mediaData: jsonForScript(media.map(function (row) {
                return { file_key: row.file_key, original_name: row.original_name };
            })),
            saved: req.query.saved === "1",
            restored: req.query.restored || "",
            isManaged: !!managedPage(meta.slug),
            canEdit: canEditPages(req.staff),
            auditHistory: await audit.loadRecordHistory(getDb(), "page", page.page_id, formatStamp)
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be loaded.");
    }
});

// Saves the edited content as a new draft version. Custom pages can also update their name and menu setting here.
app.post("/admin/pages/:slug", requireStaff, requireRole("admin"), async (req, res) => {
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let db = getDb();
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        let parsed = parseDraftBlocks(req.body);
        if (parsed.error) {
            return res.status(400).send(parsed.error);
        }
        let latest = await versionFor(page);
        let nextNumber = latest ? latest.version_number + 1 : 1;
        let versionId = await insertAndId("page_version", {
            page_id: page.page_id,
            saved_by: req.staff.staff_id,
            version_number: nextNumber,
            status: "draft",
            change_note: req.body.change_note || "Draft saved"
        }, "page_version_id");
        for (let i = 0; i < parsed.blocks.length; i += 1) {
            await db("block").insert(blockWriteFields(parsed.blocks[i], i + 1, versionId));
        }
        if (!managedPage(meta.slug)) {
            let fields = {};
            if (await db.schema.hasColumn("page", "in_menu")) {
                fields.in_menu = req.body.in_menu === "yes";
            }
            let nextName = (req.body.page_name || "").trim();
            if (nextName) fields.page_name = nextName;
            if (Object.keys(fields).length) {
                await db("page").where({ page_id: page.page_id }).update(fields);
            }
        }
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Saved draft",
            recordType: "page",
            recordId: page.page_id,
            details: req.body.change_note || "Draft saved"
        });
        res.redirect("/admin/pages/" + meta.slug + "?saved=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The draft could not be saved.");
    }
});

// Makes the latest saved version the one visitors see and records who published it.
app.post("/admin/pages/:slug/publish", requireStaff, requireRole("admin"), async (req, res) => {
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        let latest = await versionFor(page);
        if (!latest) return res.status(400).send("Save a draft first.");
        await getDb()("page_version").where({ page_version_id: latest.page_version_id }).update({
            status: "published",
            published_at: new Date()
        });
        await getDb()("page").where({ page_id: page.page_id }).update({ published_version_id: latest.page_version_id });
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Published page",
            recordType: "page",
            recordId: page.page_id,
            details: meta.name
        });
        res.redirect("/admin/pages?published=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be published.");
    }
});

// Copies an older version into a new draft for review and publishing.
app.post("/admin/pages/:slug/restore", requireStaff, requireRole("admin"), async (req, res) => {
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let db = getDb();
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        let source = await versionFor(page, Number(req.body.version_number));
        if (!source) return res.status(404).send("Version not found.");
        let blocks = await blocksForVersion(source);
        let latest = await versionFor(page);
        let nextNumber = latest ? latest.version_number + 1 : 1;
        let versionId = await insertAndId("page_version", {
            page_id: page.page_id,
            saved_by: req.staff.staff_id,
            version_number: nextNumber,
            status: "draft",
            change_note: "Restored version " + source.version_number
        }, "page_version_id");
        for (let block of blocks) {
            await db("block").insert(blockWriteFields(block, block.block_order, versionId));
        }
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Restored page version",
            recordType: "page",
            recordId: page.page_id,
            details: "Restored version " + source.version_number
        });
        res.redirect("/admin/pages/" + meta.slug + "?restored=" + source.version_number);
    } catch (err) {
        console.error(err);
        res.status(503).send("That version could not be restored.");
    }
});

// Asks an administrator to confirm removal of a custom page.
app.get("/admin/pages/:slug/delete", requireStaff, requireRole("admin"), async (req, res) => {
    if (managedPage(req.params.slug)) {
        return res.status(400).send("That page cannot be deleted.");
    }
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    res.render("admin-page-delete", { staff: req.staff, meta: meta });
});

// Removes the confirmed custom page and its saved versions.
app.post("/admin/pages/:slug/delete", requireStaff, requireRole("admin"), async (req, res) => {
    if (managedPage(req.params.slug)) {
        return res.status(400).send("That page cannot be deleted.");
    }
    let meta = await pageMeta(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let db = getDb();
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        await db.transaction(async function (trx) {
            let versions = await trx("page_version").where({ page_id: page.page_id }).select("page_version_id");
            let ids = versions.map(function (row) { return row.page_version_id; });
            if (ids.length) {
                await trx("block").whereIn("page_version_id", ids).del();
            }
            await trx("page").where({ page_id: page.page_id }).update({ published_version_id: null });
            await trx("page_version").where({ page_id: page.page_id }).del();
            await trx("page").where({ page_id: page.page_id }).del();
        });
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Deleted page",
            recordType: "page",
            recordId: page.page_id,
            details: meta.name
        });
        res.redirect("/admin/pages?deleted=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be deleted.");
    }
});

// Shows the staff inquiry and relationship list with the requested filters.
app.get("/admin/prospects", requireStaff, async (req, res) => {
    try {
        let list = await listProspects(req.query, req.staff.staff_id);
        let owners = await staffChoices();
        let overdue = await flaggedInquiries.listFlaggedInquiries(getDb(), { thresholdDays: 5 });
        let readyNewsletters = await getDb()("newsletter").where({ status: "draft" }).count("newsletter_id as total").first();
        res.render("admin-prospects", {
            staff: req.staff,
            prospects: list.rows,
            total: list.total,
            page: list.page,
            pages: list.pages,
            pageSize: PAGE_SIZE,
            query: req.query,
            owners: owners,
            statuses: PROSPECT_STATUSES,
            kinds: PROSPECT_KINDS,
            pillars: PILLARS,
            canExport: req.staff.role === "admin",
            canEdit: canEditCrm(req.staff),
            flaggedInquiries: overdue,
            unsentNewsletterCount: Number(readyNewsletters && readyNewsletters.total) || 0
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("Inquiries could not be loaded.");
    }
});

// Lets administrators download the filtered list as a spreadsheet-friendly CSV and records the export.
app.get("/admin/prospects.csv", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        req.query.page = "1";
        let list = await listProspects(req.query, req.staff.staff_id, 5000);
        let lines = [["prospect_id", "first_name", "last_name", "email", "prospect_kind", "organization", "status", "owner"].join(",")];
        list.rows.forEach(function (row) {
            lines.push([
                csvCell(row.prospect_id),
                csvCell(row.first_name),
                csvCell(row.last_name),
                csvCell(row.email),
                csvCell(row.prospect_kind),
                csvCell(row.organization),
                csvCell(row.current_status),
                csvCell(row.owner_name)
            ].join(","));
        });
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename=prospects.csv");
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Exported inquiries",
            recordType: "prospect",
            details: list.rows.length + " rows"
        });
        res.send(lines.join("\n"));
    } catch (err) {
        console.error(err);
        res.status(503).send("Export failed.");
    }
});

// Shows the form for adding an inquiry or relationship manually.
app.get("/admin/prospects/new", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let owners = await staffChoices();
    res.render("admin-prospect-edit", {
        staff: req.staff,
        prospect: {},
        pillarsSelected: [],
        supportsSelected: [],
        owners: owners,
        projects: [],
        statuses: PROSPECT_STATUSES,
        kinds: PROSPECT_KINDS,
        pillars: PILLARS,
        supports: SUPPORT_TYPES,
        isNew: true
    });
});

// Saves a record entered by a staff member.
app.post("/admin/prospects/new", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let person = namesFromBody(req.body, "first_name", "last_name", "prospect_name");
        let email = validInquiryEmail(req.body.email);
        if (!email || !person.first_name) {
            return res.status(400).send("Name and email are required.");
        }
        let prospectId = await createInquiryProspect({
            first_name: person.first_name,
            last_name: person.last_name,
            email: email,
            phone: req.body.phone,
            country: req.body.country,
            organization: req.body.organization,
            org_role: req.body.org_role,
            inquiryType: req.body.inquiry_type || (req.body.prospect_kind === "Organization" ? "business" : "donor"),
            message: req.body.message,
            source_page: req.body.source_page || "/admin",
            university_program: req.body.university_program,
            giving_range: req.body.giving_range,
            estimated_amount: req.body.estimated_amount,
            currency: req.body.currency,
            newsletter: req.body.newsletter === "yes",
            status_name: req.body.status_name,
            pillars: asList(req.body.pillars),
            supports: asList(req.body.supports)
        }, req.body.owner_staff_id || null);
        if (req.body.owner_staff_id) {
            await sendProspectAssignmentNotice(req, prospectId, req.body.owner_staff_id);
        }
        await applyInquiryTriage(prospectId);
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Created inquiry",
            recordType: "prospect",
            recordId: prospectId
        });
        res.redirect("/admin/prospects/" + prospectId);
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved.");
    }
});

// Shows one record with its contact details, notes, history, and available staff actions.
app.get("/admin/prospects/:id", requireStaff, async (req, res) => {
    try {
        let db = getDb();
        let prospect = await loadProspectRecord(req.params.id);
        if (!prospect) return res.status(404).send("Inquiry not found.");
        let history = await db("status_change")
            .join("crm_status as to_status", "to_status.crm_status_id", "status_change.to_status_id")
            .where("status_change.prospect_id", prospect.prospect_id)
            .select("status_change.status_at", "to_status.status_name")
            .orderBy("status_change.status_at", "desc");
        let notes = await db("prospect_note")
            .leftJoin("staff as author", "author.staff_id", "prospect_note.author_staff_id")
            .where("prospect_note.prospect_id", prospect.prospect_id)
            .select("prospect_note.*", "author.first_name as author_first_name", "author.last_name as author_last_name")
            .orderBy("note_at", "desc");
        notes.forEach(function (note) {
            note.author_name = displayName({ first_name: note.author_first_name, last_name: note.author_last_name });
        });
        let pillars = await db("prospect_pillar")
            .join("pillar", "pillar.pillar_id", "prospect_pillar.pillar_id")
            .where("prospect_pillar.prospect_id", prospect.prospect_id)
            .select("pillar.pillar_name as pillar");
        let supports = await db("prospect_support")
            .join("support_type", "support_type.support_type_id", "prospect_support.support_type_id")
            .where("prospect_support.prospect_id", prospect.prospect_id)
            .select("support_type.support_name as support_type");
        let owners = await staffChoices();
        let readyNewsletters = await db("newsletter").where({ status: "draft" }).count("newsletter_id as total").first();
        let submissionCount = 0;
        if (prospect.email) {
            let count = await db("inquiry_submission")
                .where({ submitted_email: inquiryProtection.normalizeEmail(prospect.email) })
                .count("inquiry_submission_id as total").first();
            submissionCount = Number(count && count.total) || 0;
        }
        let sameEmail = { total: 1 };
        if (prospect.email) {
            sameEmail = await db("inquiry")
                .join("contact", "contact.contact_id", "inquiry.contact_id")
                .where("contact.email", prospect.email)
                .count("inquiry.inquiry_id as total")
                .first();
        }
        let triage = null;
        let triageOverrides = [];
        if (await db.schema.hasTable("inquiry_triage")) {
            triage = await db("inquiry_triage").where({ prospect_id: prospect.prospect_id }).first();
            triageOverrides = await db("triage_override")
                .leftJoin("staff as changer", "changer.staff_id", "triage_override.staff_id")
                .where("triage_override.prospect_id", prospect.prospect_id)
                .select(
                    "triage_override.*",
                    "changer.first_name as changer_first_name",
                    "changer.last_name as changer_last_name"
                )
                .orderBy("overridden_at", "desc");
            triageOverrides.forEach(function (row) {
                row.changer_name = displayName({ first_name: row.changer_first_name, last_name: row.changer_last_name });
                row.overridden_at = formatStamp(row.overridden_at);
            });
            if (triage && triage.applied_at) triage.applied_at = formatStamp(triage.applied_at);
        }
        let suggestedOwnerName = "";
        if (triage) {
            suggestedOwnerName = inquiryTriage.ownerNameFromRoster(triage.predicted_owner_staff_id, owners);
            if (!suggestedOwnerName) {
                suggestedOwnerName = inquiryTriage.ownerNameFromRoster(inquiryTriage.leastLoadedOwner(owners), owners);
            }
        }
        let editSection = req.query.edit === "name" || req.query.edit === "details" ? req.query.edit : "";
        res.render("admin-prospect", {
            staff: req.staff,
            prospect: prospect,
            currentStatus: prospect.current_status || "New",
            history: history,
            notes: notes,
            pillars: pillars,
            supports: supports,
            owners: owners,
            statuses: PROSPECT_STATUSES,
            inquiryTypes: INQUIRY_TYPES,
            valueLevels: VALUE_LEVELS,
            allPillars: PILLARS,
            supportTypes: SUPPORT_TYPES,
            triage: triage,
            triageOverrides: triageOverrides,
            suggestedOwnerName: suggestedOwnerName,
            editSection: editSection,
            canEdit: canEditCrm(req.staff),
            sameEmailCount: Number(sameEmail.total || 1),
            submissionCount: submissionCount,
            celebrate: req.query.celebrate === "1" && (prospect.current_status || "") === "Closed",
            hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
            unsentNewsletterCount: Number(readyNewsletters && readyNewsletters.total) || 0,
            draftError: req.query.error || "",
            draftSent: req.query.sent === "1",
            triageSaved: req.query.triage === "1",
            auditHistory: await audit.loadRecordHistory(db, "prospect", prospect.prospect_id, formatStamp)
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The prospect could not be loaded.");
    }
});

// Shows each form submission saved under this inquiry.
app.get("/admin/prospects/:id/submissions", requireStaff, async (req, res) => {
    try {
        let db = getDb();
        let prospect = await loadProspectRecord(req.params.id);
        if (!prospect) return res.status(404).send("Inquiry not found.");
        let email = inquiryProtection.normalizeEmail(prospect.email);
        let rows = await db("inquiry_submission as submission")
            .leftJoin("prospect as linked_prospect", "linked_prospect.inquiry_id", "submission.inquiry_id")
            .where(function () {
                if (email) this.where("submission.submitted_email", email);
                this.orWhere("submission.inquiry_id", prospect.inquiry_id);
            })
            .select("submission.*", "linked_prospect.prospect_id")
            .orderBy("submission.submitted_at", "desc")
            .orderBy("submission.inquiry_submission_id", "desc");
        for (let row of rows) {
            row.pillars = await db("inquiry_submission_pillar as selected")
                .join("pillar", "pillar.pillar_id", "selected.pillar_id")
                .where({ "selected.inquiry_submission_id": row.inquiry_submission_id })
                .select("pillar.pillar_name");
            row.supports = await db("inquiry_submission_support as selected")
                .join("support_type", "support_type.support_type_id", "selected.support_type_id")
                .where({ "selected.inquiry_submission_id": row.inquiry_submission_id })
                .select("support_type.support_name");
        }
        res.render("admin-prospect-submissions", {
            staff: req.staff,
            prospect: prospect,
            email: email,
            submissions: rows
        });
    } catch (err) {
        console.error("Inquiry submission history could not be loaded:", err && err.message);
        res.status(503).send("Submission history could not be loaded.");
    }
});

// Shows the confirmation page before an authorized staff member deletes the record.
app.get("/admin/prospects/:id/delete", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    const prospect = await loadProspectRecord(req.params.id);
    if (!prospect) return res.status(404).send("Inquiry not found.");
    res.render("admin-prospect-delete", { staff: req.staff, prospect: prospect });
});

// Removes the inquiry and its own history while preserving contact records used elsewhere.
app.post("/admin/prospects/:id/delete", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        const deleted = await require("./src/delete-prospect")(getDb(), req.params.id, req.staff.staff_id);
        if (!deleted) return res.status(404).send("Inquiry not found.");
        res.redirect("/admin/prospects?deleted=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be deleted.");
    }
});

// Shows the form for editing the inquiry and contact details.
app.get("/admin/prospects/:id/edit", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let prospect = await loadProspectRecord(req.params.id);
    if (!prospect) return res.status(404).send("Inquiry not found.");
    res.redirect("/admin/prospects/" + prospect.prospect_id + "?edit=details");
});

// Checks and saves the submitted changes to the record.
app.post("/admin/prospects/:id/edit", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let db = getDb();
        let previous = await loadProspectRecord(req.params.id);
        if (!previous) return res.status(404).send("Inquiry not found.");
        let section = req.body.section === "name" || req.body.section === "details" ? req.body.section : "details";
        if (section === "name") {
            let person = namesFromBody(req.body, "first_name", "last_name", "prospect_name");
            if (!person.first_name) {
                return res.status(400).send("Name is required.");
            }
            if (previous.contact_id) {
                await db("contact").where({ contact_id: previous.contact_id }).update({
                    first_name: person.first_name,
                    last_name: person.last_name
                });
            }
        } else {
            let email = validInquiryEmail(req.body.email) || validInquiryEmail(previous.email);
            if (!email) {
                return res.status(400).send("Email is required.");
            }
            if (previous.contact_id) {
                await db("contact").where({ contact_id: previous.contact_id }).update({
                    email: email,
                    phone: emptyToNull(req.body.phone),
                    country: emptyToNull(req.body.country)
                });
            }
            if (previous.inquiry_id) {
                let organizationId = await findOrCreateOrganization(req.body.organization, orgKindFromInquiry(previous.inquiry_type));
                let amount = req.body.estimated_amount ? Number(req.body.estimated_amount) : null;
                if (!amount) amount = null;
                let currency = emptyToNull(req.body.currency);
                if (amount && !currency) currency = "USD";
                if (!amount) currency = null;
                await db("inquiry").where({ inquiry_id: previous.inquiry_id }).update({
                    organization_id: organizationId,
                    message: req.body.message || previous.message,
                    source_page: req.body.source_page || previous.source_page,
                    university_program: emptyToNull(req.body.university_program),
                    giving_range: givingRangeLabel(req.body.giving_range) || previous.giving_range,
                    estimated_amount: amount,
                    currency: currency,
                    newsletter: req.body.newsletter === "yes"
                });
            }
            await savePillarsAndSupport(req.params.id, asList(req.body.pillars), asList(req.body.supports));
        }
        let afterEdit = await loadProspectRecord(req.params.id);
        if (afterEdit) {
            await logTriageOverrides(req.params.id, req.staff.staff_id, await liveTriageValues(afterEdit));
        }
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Updated inquiry",
            recordType: "prospect",
            recordId: req.params.id
        });
        res.redirect("/admin/prospects/" + req.params.id);
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved.");
    }
});

// Saves staff decisions on suggested classifications and records where they differ.
app.post("/admin/prospects/:id/triage", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let db = getDb();
        let previous = await loadProspectRecord(req.params.id);
        if (!previous || !previous.inquiry_id) return res.status(404).send("Inquiry not found.");
        let inquiryType = inquiryTypeFromBody(req.body.inquiry_type);
        let likelyValue = VALUE_LEVELS.indexOf(req.body.likely_value) === -1 ? "medium" : req.body.likely_value;
        let isSpam = req.body.is_spam === "yes";
        let ownerId = req.body.owner_staff_id || null;
        let pillarName = pillarLabel(req.body.pillar);
        await db("inquiry").where({ inquiry_id: previous.inquiry_id }).update({
            inquiry_type: inquiryType,
            likely_value: likelyValue,
            is_spam: isSpam,
            spam_guess: isSpam ? "likely" : null
        });
        if (PILLARS.indexOf(pillarName) !== -1) await savePrimaryPillar(previous.prospect_id, pillarName);
        let ownerChanged = String(ownerId || "") !== String(previous.owner_staff_id || "");
        let ownerUpdate = { owner_staff_id: ownerId };
        if (ownerChanged) {
            ownerUpdate.owner_assigned_at = ownerId ? new Date() : null;
            ownerUpdate.assignment_reminder_claimed_at = null;
            ownerUpdate.assignment_reminder_sent_at = null;
        }
        await db("prospect").where({ prospect_id: previous.prospect_id }).update(ownerUpdate);
        if (ownerId && ownerChanged) {
            await sendProspectAssignmentNotice(req, previous.prospect_id, ownerId);
        }
        await logTriageOverrides(previous.prospect_id, req.staff.staff_id, {
            inquiry_type: inquiryType,
            pillar: pillarName,
            likely_value: likelyValue,
            is_spam: isSpam,
            owner_staff_id: ownerId
        });
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Updated triage",
            recordType: "prospect",
            recordId: previous.prospect_id
        });
        res.redirect("/admin/prospects/" + previous.prospect_id + "?triage=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("Triage could not be saved.");
    }
});

// Moves the record to a new status and records the change.
app.post("/admin/prospects/:id/status", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (PROSPECT_STATUSES.indexOf(req.body.status_name) === -1) {
        return res.status(400).send("Unknown status.");
    }
    let db = getDb();
    let previous = await db("prospect").where({ prospect_id: req.params.id }).first();
    if (!previous) return res.status(404).send("Inquiry not found.");
    let toStatus = await statusId(req.body.status_name);
    await db("prospect").where({ prospect_id: req.params.id }).update({ current_status_id: toStatus });
    await db("status_change").insert({
        prospect_id: req.params.id,
        from_status_id: previous.current_status_id,
        to_status_id: toStatus,
        changed_by_staff_id: req.staff.staff_id
    });
    await audit.recordAudit(db, {
        staffId: req.staff.staff_id,
        actionName: "Changed status",
        recordType: "prospect",
        recordId: req.params.id,
        details: req.body.status_name
    });
    let closed = req.body.status_name === "Closed";
    res.redirect("/admin/prospects/" + req.params.id + (closed ? "?celebrate=1" : ""));
});

// Changes the assigned staff member and triggers an assignment notice when applicable.
app.post("/admin/prospects/:id/owner", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let previous = await loadProspectRecord(req.params.id);
    let ownerId = req.body.owner_staff_id || null;
    let ownerChanged = previous && String(ownerId || "") !== String(previous.owner_staff_id || "");
    let ownerUpdate = { owner_staff_id: ownerId };
    if (ownerChanged) {
        ownerUpdate.owner_assigned_at = ownerId ? new Date() : null;
        ownerUpdate.assignment_reminder_claimed_at = null;
        ownerUpdate.assignment_reminder_sent_at = null;
    }
    await db("prospect").where({ prospect_id: req.params.id }).update(ownerUpdate);
    if (req.body.owner_staff_id && previous && String(req.body.owner_staff_id) !== String(previous.owner_staff_id || "")) {
        await sendProspectAssignmentNotice(req, req.params.id, req.body.owner_staff_id);
    }
    let afterOwner = await loadProspectRecord(req.params.id);
    if (afterOwner) {
        await logTriageOverrides(req.params.id, req.staff.staff_id, await liveTriageValues(afterOwner));
    }
    await audit.recordAudit(db, {
        staffId: req.staff.staff_id,
        actionName: "Changed owner",
        recordType: "prospect",
        recordId: req.params.id
    });
    res.redirect("/admin/prospects/" + req.params.id);
});

// Shows newsletter drafts and their delivery status.
app.get("/admin/newsletters", requireStaff, async (req, res) => {
    try {
        let db = getDb();
        let drafts = await newsletters.listDrafts(db);
        let selectedNewsletter = req.query.preview === "1" && req.query.id
            ? await newsletters.getDraft(db, req.query.id)
            : null;
        let recipients = await newsletters.listNewsletterRecipients(db);
        let readyCount = drafts.filter(function (draft) { return draft.status === "draft"; }).length;
        res.render("admin-newsletters", {
            staff: req.staff,
            drafts: drafts,
            selectedNewsletter: selectedNewsletter,
            unsentNewsletterCount: readyCount,
            recipientCount: recipients.length,
            hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
            canEdit: canEditCrm(req.staff),
            newsletterError: req.query.error || "",
            newsletterNotice: req.query.sent === "1" ? "Newsletter sent successfully." : (req.query.saved === "1" ? "Draft saved." : ""),
            dateStart: req.query.date_start || "",
            dateEnd: req.query.date_end || ""
        });
    } catch (err) {
        console.error("Newsletters could not be loaded:", err && err.message);
        res.status(503).send("Newsletters could not be loaded.");
    }
});

// Builds an editable newsletter draft from approved field data in the selected dates.
app.post("/admin/newsletters/draft", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (!process.env.GEMINI_API_KEY) return res.redirect("/admin/newsletters?error=nokey");
    try {
        let startDate = String(req.body.date_start || "");
        let endDate = String(req.body.date_end || "");
        newsletters.validateRange(startDate, endDate);
        let days = (Date.parse(endDate + "T00:00:00Z") - Date.parse(startDate + "T00:00:00Z")) / 86400000;
        if (days > 366) return res.redirect("/admin/newsletters?error=range");
        let draft = await newsletters.createManualDraft(getDb(), {
            startDate: startDate,
            endDate: endDate,
            generatedBy: req.staff.staff_id,
            apiKey: process.env.GEMINI_API_KEY
        });
        res.redirect("/admin/newsletters?id=" + draft.newsletter_id);
    } catch (err) {
        console.error("Manual newsletter draft failed:", err && (err.code || err.message));
        res.redirect("/admin/newsletters?error=draft");
    }
});

// Saves the draft subject and text entered by staff.
app.post("/admin/newsletters/:id/save", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let subject = String(req.body.subject || "").trim().slice(0, 200);
    let body = String(req.body.body || "").trim().slice(0, 12000);
    if (!subject || !body) return res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&error=draft");
    let updated = await getDb()("newsletter").where({ newsletter_id: req.params.id, status: "draft" })
        .update({ subject: subject, body: body });
    if (!updated) return res.status(404).send("Draft not found or already sent.");
    res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&saved=1");
});

// Sends the reviewed newsletter to opted-in recipients and tracks deliveries so retries skip people already sent it.
app.post("/admin/newsletters/:id/send", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let draft = await newsletters.getDraft(db, req.params.id);
    if (!draft || draft.status !== "draft") return res.status(404).send("Draft not found or already sent.");
    if (!process.env.SMTP_HOST) return res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&error=send");
    let recipients = await newsletters.listNewsletterRecipients(db);
    let now = new Date();
    try {
        for (let recipient of recipients) {
            let email = String(recipient.email || "").trim().toLowerCase();
            if (!email) continue;
            await db("newsletter_delivery").insert({
                newsletter_id: draft.newsletter_id,
                email: email,
                recipient_name: recipient.name || null,
                delivery_status: "pending"
            }).onConflict(["newsletter_id", "email"]).ignore();
        }
        let currentEmails = recipients.map(function (recipient) { return String(recipient.email || "").trim().toLowerCase(); }).filter(Boolean);
        if (currentEmails.length) {
            await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id })
                .whereIn("delivery_status", ["pending", "failed", "sending"])
                .whereNotIn("email", currentEmails).update({ delivery_status: "skipped", last_error: "Subscription was withdrawn before send." });
        } else {
            await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id })
                .whereIn("delivery_status", ["pending", "failed", "sending"])
                .update({ delivery_status: "skipped", last_error: "No current opted-in recipient." });
        }

        let deliveries = await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id })
            .whereIn("email", currentEmails).where(function () {
                this.whereIn("delivery_status", ["pending", "failed"])
                    .orWhere(function () { this.where("delivery_status", "sending").andWhere("claimed_at", "<", new Date(now.getTime() - 60 * 60 * 1000)); });
            });
        let hadFailure = false;
        for (let delivery of deliveries) {
            let claimedAt = new Date();
            let claim = await db("newsletter_delivery")
                .where({ newsletter_id: draft.newsletter_id, email: delivery.email })
                .where(function () {
                    this.whereIn("delivery_status", ["pending", "failed"])
                        .orWhere(function () { this.where("delivery_status", "sending").andWhere("claimed_at", "<", new Date(now.getTime() - 60 * 60 * 1000)); });
                })
                .update({ delivery_status: "sending", claimed_at: claimedAt, last_error: null });
            if (!claim) continue;
            let name = delivery.recipient_name || "there";
            let text = "Hello " + name + ",\n\n" + draft.body + "\n\nSolomon Rise & Care";
            let htmlBody = htmlEscape(draft.body).replace(/\r?\n/g, "<br>");
            let html = '<div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.6"><p>Hello ' + htmlEscape(name) + ',</p><p>' + htmlBody + '</p><p>Solomon Rise &amp; Care</p></div>';
            try {
                await sendMail(delivery.email, draft.subject, text, { html: html });
                await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id, email: delivery.email })
                    .update({ delivery_status: "sent", sent_at: new Date(), last_error: null });
            } catch (err) {
                hadFailure = true;
                await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id, email: delivery.email })
                    .update({ delivery_status: "failed", last_error: String(err.message || "send_failed").slice(0, 1000) });
                console.error("Newsletter delivery failed:", delivery.email, err && err.message);
            }
        }
        let pending = await db("newsletter_delivery").where({ newsletter_id: draft.newsletter_id }).whereIn("delivery_status", ["pending", "failed", "sending"]).count("email as total").first();
        if (!hadFailure && Number(pending && pending.total) === 0) {
            await db("newsletter").where({ newsletter_id: draft.newsletter_id, status: "draft" })
                .update({ status: "sent", sent_at: new Date() });
            return res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&sent=1");
        }
        return res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&error=send");
    } catch (err) {
        console.error("Newsletter send failed:", err && err.message);
        return res.redirect("/admin/newsletters?id=" + encodeURIComponent(req.params.id) + "&error=send");
    }
});

// Adds a staff note to this inquiry.
app.post("/admin/prospects/:id/notes", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (!(req.body.note_text || "").trim()) {
        return res.redirect("/admin/prospects/" + req.params.id);
    }
    await getDb()("prospect_note").insert({
        prospect_id: req.params.id,
        author_staff_id: req.staff.staff_id,
        note_text: req.body.note_text.trim()
    });
    await audit.recordAudit(getDb(), {
        staffId: req.staff.staff_id,
        actionName: "Added note",
        recordType: "prospect",
        recordId: req.params.id
    });
    res.redirect("/admin/prospects/" + req.params.id);
});

// Asks Gemini for an editable email reply for staff to review.
app.post("/admin/prospects/:id/draft-email", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let prospect = await loadProspectRecord(req.params.id);
    if (!prospect) return res.status(404).send("Inquiry not found.");
    if (!process.env.GEMINI_API_KEY) {
        return res.redirect("/admin/prospects/" + req.params.id + "?error=nokey");
    }
    try {
        let facts = await loadInquiryDraftFacts(prospect);
        facts.staff_first_name = req.staff.first_name;
        let drafted = await inquiryDraft.draftInquiryEmail({
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_MODEL,
            inquiry: facts
        });
        await getDb()("prospect").where({ prospect_id: prospect.prospect_id }).update({
            email_draft_subject: drafted.subject,
            email_draft_body: drafted.body,
            email_draft_at: new Date()
        });
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Drafted email",
            recordType: "prospect",
            recordId: prospect.prospect_id
        });
        res.redirect("/admin/prospects/" + req.params.id);
    } catch (err) {
        console.error("Inquiry email draft failed", err && err.code, err && err.status, err && err.detail || err);
        res.redirect("/admin/prospects/" + req.params.id + "?error=" + inquiryDraft.draftErrorCode(err));
    }
});

// Sends the reply staff chose to send and records the response.
app.post("/admin/prospects/:id/send-email", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let prospect = await loadProspectRecord(req.params.id);
    if (!prospect) return res.status(404).send("Inquiry not found.");
    let subject = String(req.body.subject || "").trim().slice(0, 200);
    let body = String(req.body.body || "").trim().slice(0, 8000);
    let email = validInquiryEmail(prospect.email);
    if (!email) {
        return res.redirect("/admin/prospects/" + req.params.id + "?error=noemail");
    }
    if (!prospect.consent_to_contact) {
        return res.redirect("/admin/prospects/" + req.params.id + "?error=noconsent");
    }
    if (!body) {
        return res.redirect("/admin/prospects/" + req.params.id + "?error=empty");
    }
    if (!subject) subject = "Following up from Solomon Rise & Care";
    try {
        let sent = await app.sendMail(email, subject, body, { replyTo: req.staff.email });
        if (!sent) {
            return res.redirect("/admin/prospects/" + req.params.id + "?error=nosmtp");
        }
        await getDb()("prospect").where({ prospect_id: prospect.prospect_id }).update({
            email_draft_subject: subject,
            email_draft_body: body,
            email_sent_at: new Date()
        });
        await getDb()("prospect_note").insert({
            prospect_id: prospect.prospect_id,
            author_staff_id: req.staff.staff_id,
            note_text: "Sent email: " + subject + "\n\n" + body
        });
        await markProspectContacted(prospect.prospect_id, req.staff.staff_id);
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Sent email",
            recordType: "prospect",
            recordId: prospect.prospect_id,
            details: subject
        });
        res.redirect("/admin/prospects/" + req.params.id + "?sent=1");
    } catch (err) {
        console.error(err);
        res.redirect("/admin/prospects/" + req.params.id + "?error=nosmtp");
    }
});

// Shows administrators the activity log, including record changes and exports.
app.get("/admin/audit", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let recordType = String(req.query.type || "");
        if (audit.RECORD_TYPES.indexOf(recordType) === -1) recordType = "";
        let events = await audit.loadAuditLog(getDb(), {
            recordType: recordType,
            limit: 200,
            formatStamp: formatStamp
        });
        res.render("admin-audit", {
            staff: req.staff,
            events: events,
            recordType: recordType,
            types: audit.RECORD_TYPES
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The audit log could not be loaded.");
    }
});

// Shows administrators saved potential partner suggestions.
app.get("/admin/partners", requireStaff, requireRole("admin"), async (req, res) => {
    let rows = await getDb()("partner_suggestion").orderBy("generated_at", "desc").orderBy("suggestion_id", "desc");
    res.render("admin-partners", {
        staff: req.staff,
        partners: rows,
        hasKey: Boolean(process.env.GEMINI_API_KEY),
        focus: req.query.focus || "",
        error: req.query.error || "",
        saved: req.query.saved === "1",
        cleared: req.query.cleared === "1",
        auditHistory: await audit.loadTypeHistory(getDb(), "partner", formatStamp)
    });
});

// Asks Gemini for potential partners and saves the suggestions for review.
app.post("/admin/partners", requireStaff, requireRole("admin"), async (req, res) => {
    let focus = String(req.body.focus || "").trim().slice(0, 500);
    if (!process.env.GEMINI_API_KEY) {
        return res.redirect("/admin/partners?error=nokey");
    }
    try {
        let found = await partners.suggestPartners({
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_MODEL,
            focus: focus
        });
        let db = getDb();
        let existing = await db("partner_suggestion").select("organization_name");
        let seen = {};
        existing.forEach(function (row) {
            seen[String(row.organization_name || "").trim().toLowerCase()] = true;
        });
        let inserted = 0;
        for (let i = 0; i < found.length; i += 1) {
            let name = found[i].name;
            let key = name.toLowerCase();
            if (seen[key]) continue;
            seen[key] = true;
            await db("partner_suggestion").insert({
                organization_name: name,
                website: found[i].website || null,
                location: found[i].location || null,
                mission_summary: found[i].mission || null,
                alignment_reason: found[i].alignment || null,
                partnership_idea: found[i].partnership_idea || null,
                contact_hint: found[i].contact_hint || null,
                search_focus: focus || null,
                generated_by: req.staff.staff_id,
                generated_at: new Date()
            });
            inserted += 1;
        }
        if (!inserted) {
            return res.redirect("/admin/partners?error=none" + (focus ? "&focus=" + encodeURIComponent(focus) : ""));
        }
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Generated partner suggestions",
            recordType: "partner",
            details: inserted + " new suggestion" + (inserted === 1 ? "" : "s")
        });
        res.redirect("/admin/partners?saved=1");
    } catch (err) {
        console.error("Partner search failed", err && err.code, err && err.status, err && err.detail || err);
        if (err && err.code === "empty_partners") {
            return res.redirect("/admin/partners?error=none" + (focus ? "&focus=" + encodeURIComponent(focus) : ""));
        }
        let code = err && err.code === "missing_key" ? "nokey" : "1";
        res.redirect("/admin/partners?error=" + code);
    }
});

// Clears saved potential partner suggestions.
app.post("/admin/partners/clear", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        await getDb()("partner_suggestion").del();
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Cleared partner suggestions",
            recordType: "partner"
        });
        res.redirect("/admin/partners?cleared=1");
    } catch (err) {
        console.error(err);
        res.redirect("/admin/partners?error=1");
    }
});

// Shows administrators the staff account list.
app.get("/admin/staff", requireStaff, requireRole("admin"), async (req, res) => {
    let people = await getDb()("staff").orderBy("last_name").orderBy("first_name");
    for (let i = 0; i < people.length; i += 1) {
        withDisplayName(people[i]);
        let weeks = await fieldWork.staffWeekSummaries(getDb(), people[i]);
        let current = fieldWork.thisWeekHours(weeks);
        people[i].week_hours = current.hours;
    }
    res.render("admin-staff", {
        staff: req.staff,
        people: people,
        saved: req.query.saved === "1",
        deleted: req.query.deleted === "1",
        error: req.query.error || ""
    });
});

// Shows the form for adding a staff account.
app.get("/admin/staff/new", requireStaff, requireRole("admin"), (req, res) => {
    res.render("admin-staff-edit", {
        staff: req.staff,
        person: {},
        isNew: true,
        roles: STAFF_ROLES,
        weeks: [],
        auditHistory: []
    });
});

// Validates the form and creates the staff account with its assigned role.
app.post("/admin/staff/new", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let passwordHash = null;
        let passwordSet = false;
        if (req.body.password) {
            passwordHash = await bcrypt.hash(req.body.password, 10);
            passwordSet = true;
        }
        let person = namesFromBody(req.body, "first_name", "last_name", "name");
        let staffId = await insertAndId("staff", {
            email: (req.body.email || "").trim().toLowerCase(),
            first_name: person.first_name,
            last_name: person.last_name,
            role: STAFF_ROLES.indexOf(req.body.role) === -1 ? "viewer" : req.body.role,
            active: req.body.active !== "no",
            mfa_enrolled: false,
            password_hash: passwordHash,
            hourly_wage: fieldWork.asNumber(req.body.hourly_wage),
            wage_currency: (req.body.wage_currency || "SBD").trim().slice(0, 3).toUpperCase() || "SBD"
        }, "staff_id");
        void passwordSet;
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Created staff",
            recordType: "staff",
            recordId: staffId,
            details: displayName(person)
        });
        res.redirect("/admin/staff?saved=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The user could not be saved.");
    }
});

// Saves a staff invoice adjustment for the chosen period.
app.post("/admin/staff/invoice/adjustment", requireStaff, requireRole("admin"), async (req, res) => {
    let start = fieldWork.asDate(req.body.start);
    let end = fieldWork.asDate(req.body.end);
    let staffId = Number(req.body.staff_id);
    let extra = Number(req.body.extra_amount);
    let note = String(req.body.note || "").trim().slice(0, 250);
    if (!start || !end || start > end || !Number.isSafeInteger(staffId) || staffId < 1 || !Number.isFinite(extra) || extra < 0 || extra > 100000000) {
        return res.status(400).send("Enter a valid invoice period, staff member, and nonnegative extra amount.");
    }
    let person = await getDb()("staff").where({ staff_id: staffId }).first();
    if (!person) return res.status(404).send("Staff member not found.");
    let currency = (person.wage_currency || "SBD").trim().slice(0, 3).toUpperCase() || "SBD";
    await getDb()("staff_invoice_adjustment").insert({ staff_id: staffId, period_start: start, period_end: end, extra_amount: Math.round(extra * 100) / 100, currency: currency, note: note || null, updated_by: req.staff.staff_id, updated_at: new Date() })
        .onConflict(["staff_id", "period_start", "period_end"]).merge(["extra_amount", "currency", "note", "updated_by", "updated_at"]);
    await audit.recordAudit(getDb(), { staffId: req.staff.staff_id, actionName: "Updated invoice bonus", recordType: "staff", recordId: staffId, details: start + " to " + end + ": " + extra + " " + currency + (note ? " — " + note : "") });
    res.redirect("/admin/staff/invoice?start=" + encodeURIComponent(start) + "&end=" + encodeURIComponent(end));
});

// Downloads invoice calculations for the selected dates as a CSV.
app.get("/admin/staff/invoice.csv", requireStaff, requireRole("admin"), async (req, res) => {
    let start = fieldWork.asDate(req.query.start), end = fieldWork.asDate(req.query.end);
    if (!start || !end || start > end) return res.status(400).send("Choose a valid invoice period.");
    let hours = await fieldWork.hoursByStaffInRange(getDb(), start, end);
    let people = hours.length ? await getDb()("staff").whereIn("staff_id", hours.map(row => row.staff_id)) : [];
    let adjustments = await getDb()("staff_invoice_adjustment").where({ period_start: start, period_end: end });
    let personById = Object.fromEntries(people.map(person => [String(person.staff_id), person]));
    let adjustmentById = Object.fromEntries(adjustments.map(row => [String(row.staff_id), row]));
    let csv = [['Staff','Period start','Period end','Hours','Hourly wage','Base amount','Bonus','Bonus note','Currency','Total owed']];
    let totals = {};
    for (let item of hours) {
        let person = personById[String(item.staff_id)];
        let wage = person ? fieldWork.asNumber(person.hourly_wage) : null;
        if (wage == null) return res.status(400).send("Set an hourly wage for every staff member before exporting this invoice.");
        let bonus = adjustmentById[String(item.staff_id)];
        let extra = bonus ? Number(bonus.extra_amount) || 0 : 0;
        let currency = person.wage_currency || 'SBD';
        let baseCents = Math.round(item.hours * wage * 100);
        let totalCents = baseCents + Math.round(extra * 100);
        csv.push([displayName(person), start, end, item.hours, wage, baseCents / 100, extra, bonus && bonus.note || '', currency, totalCents / 100]);
        totals[currency] = (totals[currency] || 0) + totalCents;
    }
    for (let currency of Object.keys(totals).sort()) csv.push(['GRAND TOTAL', start, end, '', '', '', '', '', currency, totals[currency] / 100]);
    // Escapes csv.
    let escapeCsv = value => '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
    res.set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition','attachment; filename="staff-invoice-' + start + '-to-' + end + '.csv"').send(csv.map(row => row.map(escapeCsv).join(',')).join('\r\n') + '\r\n');
});

// Shows pay-period hours, wage information, and adjustments for review.
app.get("/admin/staff/invoice", requireStaff, requireRole("admin"), async (req, res) => {
    let start = fieldWork.asDate(req.query.start);
    let end = fieldWork.asDate(req.query.end);
    let rows = [];
    let totals = [];
    let message = "";
    if (start && end) {
        let hours = await fieldWork.hoursByStaffInRange(getDb(), start, end);
        if (!hours.length) {
            message = "No approved hours in this pay period.";
        } else {
            let people = await getDb()("staff").whereIn("staff_id", hours.map(function (item) {
                return item.staff_id;
            }));
            let byId = {};
            people.forEach(function (person) {
                byId[String(person.staff_id)] = withDisplayName(person);
            });
            let byCurrency = {};
            let rowsForPeriod = hours.map(function (item) {
                let person = byId[String(item.staff_id)];
                let wage = person ? fieldWork.asNumber(person.hourly_wage) : null;
                let currency = (person && person.wage_currency ? String(person.wage_currency) : "SBD").trim() || "SBD";
                let amount = wage == null ? null : Math.round(item.hours * wage * 100) / 100;
                if (amount != null) {
                    if (!byCurrency[currency]) byCurrency[currency] = 0;
                    byCurrency[currency] += amount;
                }
                return {
                    staffId: item.staff_id,
                    name: person ? person.name : "Staff",
                    hours: item.hours,
                    wage: wage,
                    currency: currency,
                    amount: amount,
                    wageMissing: wage == null
                };
            });
            rowsForPeriod.sort(function (a, b) {
                return a.name.localeCompare(b.name);
            });
            let adjustments = await getDb()("staff_invoice_adjustment").where({ period_start: start, period_end: end });
            let adjustmentsByStaff = {};
            adjustments.forEach(function (item) { adjustmentsByStaff[String(item.staff_id)] = item; });
            rows = rowsForPeriod;
            byCurrency = {};
            rows.forEach(function (row) {
                let item = adjustmentsByStaff[String(row.staffId)];
                let baseCents = row.amount == null ? null : Math.round(row.amount * 100);
                let extraCents = item ? Math.round(Number(item.extra_amount) * 100) : 0;
                row.extraAmount = extraCents / 100;
                row.extraNote = item ? item.note || "" : "";
                row.total = baseCents == null ? null : (baseCents + extraCents) / 100;
                if (row.total != null) byCurrency[row.currency] = (byCurrency[row.currency] || 0) + baseCents + extraCents;
            });
            totals = Object.keys(byCurrency).sort().map(function (currency) {
                return {
                    currency: currency,
                    amount: Number((byCurrency[currency] / 100).toFixed(2))
                };
            });
        }
    }
    res.render("admin-staff-invoice", {
        staff: req.staff,
        start: start || "",
        end: end || "",
        rows: rows,
        totals: totals,
        message: message,
        showResults: Boolean(start && end)
    });
});

// Shows the selected staff account and its access settings.
app.get("/admin/staff/:id/edit", requireStaff, requireRole("admin"), async (req, res) => {
    let person = withDisplayName(await getDb()("staff").where({ staff_id: req.params.id }).first());
    if (!person) return res.status(404).send("Staff member not found.");
    let weeks = await fieldWork.staffWeekSummaries(getDb(), person);
    res.render("admin-staff-edit", {
        staff: req.staff,
        person: person,
        isNew: false,
        roles: STAFF_ROLES,
        weeks: weeks,
        auditHistory: await audit.loadRecordHistory(getDb(), "staff", person.staff_id, formatStamp)
    });
});

// Saves the account changes supplied by an administrator.
app.post("/admin/staff/:id/edit", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let person = namesFromBody(req.body, "first_name", "last_name", "name");
        let updates = {
            email: (req.body.email || "").trim().toLowerCase(),
            first_name: person.first_name,
            last_name: person.last_name,
            role: STAFF_ROLES.indexOf(req.body.role) === -1 ? "viewer" : req.body.role,
            active: req.body.active !== "no",
            hourly_wage: fieldWork.asNumber(req.body.hourly_wage),
            wage_currency: (req.body.wage_currency || "SBD").trim().slice(0, 3).toUpperCase() || "SBD"
        };
        if (req.body.password) {
            updates.password_hash = await bcrypt.hash(req.body.password, 10);
        }
        // Lets them scan a new authenticator app on the next sign-in.
        if (req.body.reset_mfa === "yes") {
            updates.mfa_enrolled = false;
            updates.mfa_secret = null;
        }
        await getDb()("staff").where({ staff_id: req.params.id }).update(updates);
        await audit.recordAudit(getDb(), {
            staffId: req.staff.staff_id,
            actionName: "Updated staff",
            recordType: "staff",
            recordId: req.params.id,
            details: displayName(person)
        });
        res.redirect("/admin/staff?saved=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The user could not be saved.");
    }
});

// Marks a selected week as paid for this worker.
app.post("/admin/staff/:id/pay-week", requireStaff, requireRole("admin"), async (req, res) => {
    let weekStart = fieldWork.asDate(req.body.week_start);
    if (!weekStart) return res.redirect("/admin/staff/" + req.params.id + "/edit");
    let db = getDb();
    let existing = await db("staff_pay_week").where({ staff_id: req.params.id, week_start: weekStart }).first();
    if (existing) {
        await db("staff_pay_week").where({ pay_week_id: existing.pay_week_id }).update({ paid: true });
    } else {
        await db("staff_pay_week").insert({
            staff_id: req.params.id,
            week_start: weekStart,
            paid: true
        });
    }
    await audit.recordAudit(db, {
        staffId: req.staff.staff_id,
        actionName: "Marked pay week paid",
        recordType: "staff",
        recordId: req.params.id,
        details: weekStart
    });
    res.redirect("/admin/staff/" + req.params.id + "/edit");
});

// Clear or reassign references that would prevent a staff account from being removed.
async function reassignStaffWork(db, fromId, toId) {
    await db("prospect").where({ owner_staff_id: fromId }).update({ owner_staff_id: null });
    await db("login_attempt").where({ staff_id: fromId }).update({ staff_id: null });
    await db("status_change").where({ changed_by_staff_id: fromId }).update({ changed_by_staff_id: null });
    await db("audit_log").where({ staff_id: fromId }).update({ staff_id: null });
    if (await db.schema.hasTable("inquiry_triage")) {
        await db("inquiry_triage").where({ predicted_owner_staff_id: fromId }).update({ predicted_owner_staff_id: null });
    }
    if (await db.schema.hasTable("triage_override")) {
        await db("triage_override").where({ staff_id: fromId }).update({ staff_id: null });
    }
    if (await db.schema.hasTable("field_entry")) {
        await db("field_entry").where({ reviewed_by: fromId }).update({ reviewed_by: null });
        await db("field_entry").where({ recorded_by: fromId }).update({ recorded_by: toId });
    }
    await db("prospect_note").where({ author_staff_id: fromId }).update({ author_staff_id: toId });
    await db("page_version").where({ saved_by: fromId }).update({ saved_by: toId });
}

// Shows the account before an administrator confirms removal.
app.get("/admin/staff/:id/delete", requireStaff, requireRole("admin"), async (req, res) => {
    let person = withDisplayName(await getDb()("staff").where({ staff_id: req.params.id }).first());
    if (!person) return res.status(404).send("Staff member not found.");
    res.render("admin-staff-delete", { staff: req.staff, person: person });
});

// Removes the staff account after handling database records that still refer to it.
app.post("/admin/staff/:id/delete", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let db = getDb();
        let person = await db("staff").where({ staff_id: req.params.id }).first();
        if (!person) return res.status(404).send("Staff member not found.");
        if (String(person.staff_id) === String(req.staff.staff_id)) {
            return res.redirect("/admin/staff?error=self");
        }
        if (person.role === "admin") {
            let admins = await db("staff").where({ role: "admin", active: true });
            if (admins.length <= 1) {
                return res.redirect("/admin/staff?error=lastadmin");
            }
        }
        await reassignStaffWork(db, person.staff_id, req.staff.staff_id);
        await db("staff").where({ staff_id: person.staff_id }).del();
        await audit.recordAudit(db, {
            staffId: req.staff.staff_id,
            actionName: "Deleted staff",
            recordType: "staff",
            recordId: person.staff_id,
            details: displayName(person)
        });
        res.redirect("/admin/staff?deleted=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The user could not be deleted.");
    }
});

// Looks up a custom page by its address and shows the published version. Unknown addresses continue to the missing-page handler.
app.get("/:slug", async (req, res, next) => {
    let slug = req.params.slug || "";
    if (!slug || slug.indexOf(".") !== -1 || RESERVED_SLUGS.indexOf(slug) !== -1) return next();
    try {
        let page = await pageBySlug(slug);
        if (!page || !page.published_version_id) return res.status(404).send("Page not found.");
        let blocks = await publishedBlocks(slug);
        res.render("page", {
            blocks: blocks,
            previewNote: null,
            meta: { name: page.page_name, slug: page.page_slug, path: "/" + page.page_slug }
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be loaded.");
    }
});

if (require.main === module) {
    const server = app.listen(process.env.PORT || 3000, "0.0.0.0", async () => {
        try {
            await ensureTables();
            await generateWeeklyNewsletter();
            sendOverdueAssignmentReminders().catch(function (err) {
                console.error("Assignment reminder check failed:", err && err.message);
            });
            setInterval(generateWeeklyNewsletter, 12 * 60 * 60 * 1000).unref();
            setInterval(function () {
                sendOverdueAssignmentReminders().catch(function (err) {
                    console.error("Assignment reminder check failed:", err && err.message);
                });
            }, 60 * 60 * 1000).unref();
            setInterval(function () {
                inquiryProtection.removeExpiredCounters(getDb()).catch(function (err) {
                    console.error("Inquiry rate-limit cleanup failed:", err && err.message);
                });
            }, 24 * 60 * 60 * 1000).unref();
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
