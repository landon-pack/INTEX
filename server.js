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

// One local stylesheet. Cache it so a return visit does not download it again.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "7d" }));

app.use(session({
    secret: process.env.SESSION_SECRET || "intex_secret",
    resave: false,
    saveUninitialized: false
}));


app.get('/health/live', (_req, res) => res.json({ status: 'live' }));

app.get("/", (req, res) => {
    console.log(req.hostname);
    console.log(req.url);
    res.render("index", { universityView: null });
});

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

const { randomBytes, createHash } = require('node:crypto');

const universityPath = '/university-projects';
const knex = process.env.DATABASE_URL ? require('knex')({
  client: 'pg',
  connection: process.env.DATABASE_URL,
  pool: { min: 0, max: 5 }
}) : null;

// Store a fingerprint so an application code cannot be read from the database.
function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function field(body, key, limit) {
  const value = body?.[key];
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : '';
}

function renderUniversityPage(res, view, locals) {
  const template = view === "staff" ? "admin" : "index";
  res.render(template, { ...locals, universityView: view, universityReview: view === "staff", mount: universityPath });
}

function requireDatabase(_req, res, next) {
  if (knex) return next();
  res.status(503).send('University project submissions are temporarily unavailable.');
}

function requireReviewer(req, res, next) {
  const user = req.session?.user;
  if (!process.env.SESSION_SECRET || !user?.id || !['admin', 'editor'].includes(user.role)) {
    return res.status(403).send('Staff reviewer access is required.');
  }
  res.set('Cache-Control', 'no-store');
  next();
}

app.get(universityPath, async (_req, res) => {
  const projects = knex ? await knex('university_project')
    .select('id', 'title', 'problem')
    .where('is_open', true)
    .orderBy('title') : [];
  renderUniversityPage(res, 'board', { title: 'University project board', projects });
});

app.post(universityPath + '/apply', requireDatabase, async (req, res) => {
  const project = field(req.body, 'project', 10);
  const team = field(req.body, 'team', 120);
  const university = field(req.body, 'university', 160);
  const email = field(req.body, 'email', 254).toLowerCase();
  const proposal = field(req.body, 'proposal', 5000);
  if (!/^\d{1,9}$/.test(project) || !team || !university || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !proposal || req.body.consent !== 'yes') {
    return res.status(400).send('Enter a team, university, valid email, proposal, and permission to contact you.');
  }
  const token = randomBytes(24).toString('hex');
  // Check that the project is still open in the same statement that inserts the application.
  const result = await knex.raw(`
    INSERT INTO university_application (project_id, team_name, university, email, proposal, access_digest)
    SELECT id, ?, ?, ?, ?, ? FROM university_project WHERE id = ? AND is_open
    ON CONFLICT (project_id, email) DO NOTHING RETURNING id`, [team, university, email, proposal, digest(token), project]);
  if (!result.rowCount) return res.status(409).send('This project is closed or an application already exists for that email.');
  res.set('Cache-Control', 'no-store');
  renderUniversityPage(res.status(201), 'receipt', { title: 'Application received', token });
});

app.post(universityPath + '/team', requireDatabase, async (req, res) => {
  const token = field(req.body, 'token', 48);
  const application = await knex('university_application')
    .select('id')
    .where('access_digest', digest(token))
    .first();
  if (!application) return res.status(404).send('Application code not found.');
  req.session.universityApplicationId = application.id;
  delete req.session.universityCsrf;
  res.redirect(303, `${universityPath}/team`);
});

function requireTeam(req, res, next) {
  if (!req.session.universityApplicationId) return res.redirect(303, universityPath);
  res.set('Cache-Control', 'no-store');
  next();
}

function csrf(req, res, next) {
  // Each protected form includes a token that must match the current session.
  if (!req.session.universityCsrf) {
    req.session.universityCsrf = randomBytes(32).toString('hex');
  }
  if (req.method === 'POST' && req.body?.csrf !== req.session.universityCsrf) return res.sendStatus(403);
  res.locals.csrf = req.session.universityCsrf;
  next();
}

app.get(universityPath + '/team', requireDatabase, requireTeam, csrf, async (req, res) => {
  const id = req.session.universityApplicationId;
  const application = await knex('university_application as a')
    .join('university_project as p', 'p.id', 'a.project_id')
    .select('a.status', 'p.title')
    .where('a.id', id)
    .first();
  if (!application) return res.sendStatus(404);
  const milestones = await knex('university_milestone').where('application_id', id).orderBy('position');
  renderUniversityPage(res, 'team', { title: 'Your application', application, milestones });
});

app.post(universityPath + '/team/report', requireDatabase, requireTeam, csrf, async (req, res) => {
  const report = field(req.body, 'report', 5000);
  const position = field(req.body, 'position', 4);
  if (!report || !/^\d{1,4}$/.test(position)) return res.sendStatus(400);
  const updated = await knex('university_milestone')
    .where({ application_id: req.session.universityApplicationId, position })
    .whereNull('released_at')
    .update({ report, reported_at: knex.fn.now(), report_revision: knex.raw('report_revision + 1') });
  if (!updated) return res.sendStatus(409);
  res.redirect(303, `${universityPath}/team`);
});

app.use(universityPath + '/staff', requireReviewer, requireDatabase, csrf);

app.get(universityPath + '/staff', async (_req, res) => {
  const projects = await knex('university_project').select('id', 'title', 'is_open').orderBy('title');
  const applications = await knex('university_application as a')
    .join('university_project as p', 'p.id', 'a.project_id')
    .select('a.id', 'a.team_name', 'a.university', 'a.email', 'a.proposal',
      'a.status', 'a.impact', 'a.feasibility', 'a.local_fit', 'p.title')
    .orderBy('a.id', 'desc');
  const milestones = await knex('university_milestone').orderBy('position');
  renderUniversityPage(res, 'staff', { title: 'Review university applications', projects, applications, milestones });
});

app.post(universityPath + '/staff/projects', async (req, res) => {
  const title = field(req.body, 'title', 120);
  const problem = field(req.body, 'problem', 4000);
  if (!title || !problem) return res.sendStatus(400);
  await knex('university_project').insert({ title, problem, is_open: true });
  res.redirect(303, `${universityPath}/staff`);
});

app.post(universityPath + '/staff/projects/status', async (req, res) => {
  const id = field(req.body, 'id', 9);
  const state = field(req.body, 'state', 6);
  if (!/^\d+$/.test(id) || !['open', 'closed'].includes(state)) return res.sendStatus(400);
  const updated = await knex('university_project').where('id', id).update({ is_open: state === 'open' });
  if (!updated) return res.sendStatus(404);
  res.redirect(303, `${universityPath}/staff`);
});

app.post(universityPath + '/staff/review', async (req, res) => {
  const id = field(req.body, 'id', 9);
  const impact = field(req.body, 'impact', 1);
  const feasibility = field(req.body, 'feasibility', 1);
  const localFit = field(req.body, 'local_fit', 1);
  const status = field(req.body, 'decision', 8);
  const validScores = [impact, feasibility, localFit].every((score) => /^[1-5]$/.test(score));
  if (!/^\d+$/.test(id) || !validScores || !['pending', 'approved', 'declined'].includes(status)) return res.sendStatus(400);
  const updated = await knex('university_application')
    .where({ id, status: 'pending' })
    .update({ impact, feasibility, local_fit: localFit, status, reviewed_by: req.session.user.id });
  if (!updated) return res.sendStatus(409);
  res.redirect(303, `${universityPath}/staff`);
});

app.post(universityPath + '/staff/milestones', async (req, res) => {
  const id = field(req.body, 'id', 9);
  const position = field(req.body, 'position', 4);
  const title = field(req.body, 'title', 160);
  const award = field(req.body, 'award', 8);
  if (!/^\d+$/.test(id) || !/^[1-9]\d*$/.test(position) || !title || !/^[1-9]\d*$/.test(award)) return res.sendStatus(400);
  const result = await knex.raw(`INSERT INTO university_milestone (application_id, position, title, award_sbd)
    SELECT id, ?, ?, ? FROM university_application WHERE id = ? AND status = 'approved'
    ON CONFLICT DO NOTHING`, [position, title, award, id]);
  if (!result.rowCount) return res.sendStatus(409);
  res.redirect(303, `${universityPath}/staff`);
});

app.post(universityPath + '/staff/release', async (req, res) => {
  const id = field(req.body, 'id', 9);
  const position = field(req.body, 'position', 4);
  const revision = field(req.body, 'revision', 9);
  if (!/^\d+$/.test(id) || !/^\d+$/.test(position) || !/^[1-9]\d*$/.test(revision)) return res.sendStatus(400);
  // Only release funding for the same report version that staff opened and reviewed.
  const updated = await knex('university_milestone')
    .where({ application_id: id, position, report_revision: revision })
    .whereNull('released_at')
    .update({ released_at: knex.fn.now(), released_by: req.session.user.id });
  if (!updated) return res.sendStatus(409);
  res.redirect(303, `${universityPath}/staff`);
});

// Staff link at the bottom of the homepage. The page is empty for now.
app.get("/admin", (req, res) => {
    res.render("admin", { universityReview: false });
});
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
