let express = require('express');
let app = express();
let path = require("path");
let bodyParser = require("body-parser");
let session = require("express-session");
let multer = require("multer");
let fs = require("fs");
const { getDb, closeDb } = require('./src/db');

app.disable("x-powered-by");

app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// One local stylesheet. Cache it so a return visit does not download it again.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "7d" }));

app.use(session({
    secret: process.env.SESSION_SECRET || "intex_secret",
    resave: false,
    saveUninitialized: false
}));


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
    res.render("index");
});

// Blank pages for teammates. The route is here so the homepage tabs resolve.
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
    // Only allow inquiry types that appear in the contact form.
    let inquiryTypes = ["donor", "funder", "university", "business", "volunteer", "other"];
    let inquiryType = inquiryTypes.includes(req.query.type) ? req.query.type : "";
    res.render("contact", { inquiryType: inquiryType });
});

// Staff link at the bottom of the homepage. The page is empty for now.
app.get("/admin", (req, res) => {
    res.render("admin");
});
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
