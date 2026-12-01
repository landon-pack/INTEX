let express = require('express');
let app = express();
let path = require("path");
let bodyParser = require("body-parser");
let session = require("express-session");
let multer = require("multer");
let fs = require("fs");

app.disable("x-powered-by");

app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.static(path.join(__dirname, "public")));

app.use(session({
    secret: process.env.SESSION_SECRET || "intex_secret",
    resave: false,
    saveUninitialized: false
}));


app.get('/health/live', (_req, res) => res.json({ status: 'live' }));


app.get('/', (_req, res) => res.render('index', { title: 'INTEX' }));
app.get('/about', (_req, res) => res.render('about', { title: 'About', currentPage: 'about' }));
app.get('/accountability', (_req, res) => res.render('accountability', { title: 'Accountability', currentPage: 'accountability' }));
app.use('/university-projects', require('./routes/university-projects'));
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
