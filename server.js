let express = require('express');
let app = express();
let path = require("path");
let bodyParser = require("body-parser");
let session = require("express-session");
let multer = require("multer");
let fs = require("fs");
const { getDb, closeDb } = require('./src/db');

app.disable("x-powered-by");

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
    saveUninitialized: false
}));

// These endpoints let hosting services check whether the app is running and can reach its database.
app.get('/health/live', (_req, res) => res.json({ status: 'live' }));
app.get('/health/ready', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        await getDb().raw('select 1');
        res.json({ status: 'ready' });
    } catch {
        res.status(503).json({ status: 'not ready' });
    }
});

app.get("/", (req, res) => {
    console.log(req.hostname);
    console.log(req.url);
    // Render the homepage template for visitors who open the site's root address.
    res.render("index");
});

// These routes connect the navigation links to their matching EJS page templates.
app.get("/about", (req, res) => {
    res.render("about");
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

app.get("/get-involved", (req, res) => {
    res.render("get-involved");
});

app.get("/contact", (req, res) => {
    // Keep only inquiry types that the contact form recognizes, then pass the selection to its template.
    let inquiryTypes = ["donor", "funder", "university", "business", "volunteer", "other"];
    let inquiryType = inquiryTypes.includes(req.query.type) ? req.query.type : "";
    res.render("contact", { inquiryType: inquiryType });
});

// Staff link at the bottom of the homepage. The page is empty for now.
app.get("/admin", (req, res) => {
    res.render("admin");
});
if (require.main === module) {
  // Start the web server only when this file is run directly; exporting app also lets other files use it.
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  // On shutdown, stop accepting requests and close the database connection cleanly.
  process.on('SIGTERM', () => {
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
