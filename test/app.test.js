// Starts a separate copy of the site and checks it with the same kinds of requests a browser sends.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testDatabasePath = path.join(os.tmpdir(), `intex-app-test-${process.pid}-${crypto.randomUUID()}.sqlite`);
process.env.SQLITE_DB_FILE = testDatabasePath;
const app = require('../server');

after(async () => {
  await app.closeDb();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(testDatabasePath + suffix);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
});

// Starts the test server with its isolated database and environment settings.
async function start() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

test('field dates stay YYYY-MM-DD for postgres Date values', () => {
  const fieldWork = require('../src/field-work');
  assert.equal(fieldWork.asDate('2026-12-01'), '2026-12-01');
  assert.equal(fieldWork.asDate(new Date('2026-12-01T00:00:00.000Z')), '2026-12-01');
  assert.equal(fieldWork.mondayOf('2026-12-03'), '2026-11-30');
  const honiara = fieldWork.coordsForName('Honiara');
  assert.ok(honiara);
  assert.equal(fieldWork.mapCoordsForEntry({ community_name: 'Honiara' }).latitude, honiara.latitude);
});

test('deployment endpoints respond over HTTP', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const live = await fetch(`${base}/health/live`);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: 'live' });
  const ready = await fetch(`${base}/health/ready`);
  assert.equal(ready.status, 503);
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ready.json(), { status: 'not ready' });
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const homeHtml = await page.text();
  assert.match(homeHtml, /Solomon Rise/);
  assert.match(homeHtml, />About Us<\/a>/);
  assert.doesNotMatch(homeHtml, /class="home-text-link"/);
  assert.match(homeHtml, /<p class="actions"><a class="btn" href="\/businesses">Check out our businesses<\/a><\/p>/);
  assert.doesNotMatch(homeHtml, /home-invitation[\s\S]*?<a class="btn"/);
});

test('staff login is shown to anonymous visitors', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = await fetch(`${base}/admin`);
  assert.equal(login.status, 200);
  const html = await login.text();
  assert.match(html, /Staff sign in/);
  assert.match(html, /class="sf-badge" src="\/images\/shave-ice-mark\.png"/);
  assert.match(html, /Remember me for 14 days/);
  assert.match(html, /Email or username/);
});

test('explicit test administrator can sign in without MFA', async (t) => {
  process.env.TEST_ADMIN_MFA_BYPASS = 'true';
  process.env.TEST_ADMIN_USERNAME = 'admin';
  process.env.TEST_ADMIN_PASSWORD = 'admintester12';
  t.after(() => {
    delete process.env.TEST_ADMIN_MFA_BYPASS;
    delete process.env.TEST_ADMIN_USERNAME;
    delete process.env.TEST_ADMIN_PASSWORD;
  });
  await app.ensureTables();
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));

  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'admin', password: 'admintester12' }),
    redirect: 'manual'
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/admin/prospects');

  const prospects = await fetch(`${base}/admin/prospects`, {
    headers: { cookie: cookieHeader(login) },
    redirect: 'manual'
  });
  assert.equal(prospects.status, 200);

  const fieldLoginPage = await fetch(`${base}/field/login`);
  const fieldLoginHtml = await fieldLoginPage.text();
  assert.match(fieldLoginHtml, /Email or username/);
  assert.match(fieldLoginHtml, /type="text" id="email"/);
  const fieldLogin = await fetch(`${base}/field/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'admin', password: 'admintester12' }),
    redirect: 'manual'
  });
  assert.equal(fieldLogin.status, 302);
  assert.equal(fieldLogin.headers.get('location'), '/field');
  const fieldHome = await fetch(`${base}/field`, {
    headers: { cookie: cookieHeader(fieldLogin) },
    redirect: 'manual'
  });
  assert.equal(fieldHome.status, 200);
});

test('staff CRM routes redirect when there is no session', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const prospects = await fetch(`${base}/admin/prospects`, { redirect: 'manual' });
  assert.equal(prospects.status, 302);
  assert.equal(prospects.headers.get('location'), '/admin');
  const users = await fetch(`${base}/admin/staff`, { redirect: 'manual' });
  assert.equal(users.status, 302);
  const deleteUser = await fetch(`${base}/admin/staff/1/delete`, { redirect: 'manual' });
  assert.equal(deleteUser.status, 302);
  const pages = await fetch(`${base}/admin/pages`, { redirect: 'manual' });
  assert.equal(pages.status, 302);
  const csv = await fetch(`${base}/admin/prospects.csv`, { redirect: 'manual' });
  assert.equal(csv.status, 302);
  const partners = await fetch(`${base}/admin/partners`, { redirect: 'manual' });
  assert.equal(partners.status, 302);
  assert.equal(partners.headers.get('location'), '/admin');
  const auditLog = await fetch(`${base}/admin/audit`, { redirect: 'manual' });
  assert.equal(auditLog.status, 302);
  assert.equal(auditLog.headers.get('location'), '/admin');
  const draftEmail = await fetch(`${base}/admin/prospects/1/draft-email`, { method: 'POST', redirect: 'manual' });
  assert.equal(draftEmail.status, 302);
  assert.equal(draftEmail.headers.get('location'), '/admin');
  const triageSave = await fetch(`${base}/admin/prospects/1/triage`, { method: 'POST', redirect: 'manual' });
  assert.equal(triageSave.status, 302);
  assert.equal(triageSave.headers.get('location'), '/admin');
  const sendEmail = await fetch(`${base}/admin/prospects/1/send-email`, { method: 'POST', redirect: 'manual' });
  assert.equal(sendEmail.status, 302);
  const draftHighlight = await fetch(`${base}/admin/entries/1/draft-highlight`, { method: 'POST', redirect: 'manual' });
  assert.equal(draftHighlight.status, 302);
  assert.equal(draftHighlight.headers.get('location'), '/admin');
  const saveHighlight = await fetch(`${base}/admin/entries/1/save-highlight`, { method: 'POST', redirect: 'manual' });
  assert.equal(saveHighlight.status, 302);
  const mfa = await fetch(`${base}/admin/mfa`, { redirect: 'manual' });
  assert.equal(mfa.status, 302);
  assert.equal(mfa.headers.get('location'), '/admin');
});

test('contact thank-you query still renders the form', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const page = await fetch(`${base}/contact`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Send an inquiry/);
});

test('contact form POST creates an inquiry and redirects', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });
  const db = require('../src/db').getDb();
  await db('staff').insert([
    { first_name: 'Landon', last_name: 'Pack', email: 'pack@example.test', role: 'editor', active: true },
    { first_name: 'Landon', last_name: 'McBride', email: 'mcbride@example.test', role: 'editor', active: true },
    { first_name: 'Bradley', last_name: 'Cox', email: 'cox@example.test', role: 'editor', active: true }
  ]);
  const body = new URLSearchParams({
    inquiryType: 'donor',
    first_name: 'Website',
    last_name: 'Tester',
    email: 'website.tester@example.com',
    country: 'United States',
    message: 'I would like to help.',
    consent: 'yes',
    sourcePage: '/contact'
  });
  const res = await fetch(`${base}/contact`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual'
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/contact');
  const thanks = await fetch(`${base}/contact`, {
    headers: { cookie: cookieHeader(res) }
  });
  assert.equal(thanks.status, 200);
  assert.match(await thanks.text(), /Thank you/);
  const saved = await db('prospect')
    .join('inquiry', 'inquiry.inquiry_id', 'prospect.inquiry_id')
    .join('contact', 'contact.contact_id', 'inquiry.contact_id')
    .join('staff', 'staff.staff_id', 'prospect.owner_staff_id')
    .where('contact.email', 'website.tester@example.com')
    .select('staff.first_name', 'staff.last_name', 'prospect.owner_assigned_at').first();
  assert.ok(saved);
  assert.ok(['Landon Pack', 'Landon McBride', 'Bradley Cox'].includes(`${saved.first_name} ${saved.last_name}`));
  assert.ok(saved.owner_assigned_at);

});

// Builds the cookie header used by requests in the integration tests.
function cookieHeader(res) {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return raw.map(part => part.split(';')[0]).join('; ');
}

// Extracts the session cookie returned by a login response.
function sidCookie(res) {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return raw.find(part => part.indexOf('connect.sid=') === 0) || raw[0] || '';
}

// Logs a field worker into the test application and returns the authenticated cookie.
async function loginField(base, email, password, remember) {
  const body = { email, password };
  if (remember) body.remember = 'yes';
  const login = await fetch(`${base}/field/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    redirect: 'manual'
  });
  const initialCookie = cookieHeader(login);
  const mfaPath = login.headers.get('location');
  if (login.status === 302 && ['/admin/mfa', '/field/mfa'].includes(mfaPath)) {
    const page = await fetch(`${base}${mfaPath}`, { headers: { cookie: initialCookie } });
    const html = await page.text();
    const codeMatch = html.match(/Test login code \(this computer only\): <strong>(\d{6})<\/strong>/);
    if (codeMatch) {
      const completed = await fetch(`${base}${mfaPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: initialCookie },
        body: new URLSearchParams({ code: codeMatch[1] }),
        redirect: 'manual'
      });
      const setCookie = sidCookie(completed);
      return {
        status: completed.status,
        location: completed.headers.get('location'),
        cookie: [initialCookie, cookieHeader(completed)].filter(Boolean).join('; '),
        setCookie: setCookie || sidCookie(login)
      };
    }
  }
  return {
    status: login.status,
    location: mfaPath,
    cookie: initialCookie,
    setCookie: sidCookie(login)
  };
}

// Logs an administrator into the test application and returns the authenticated cookie.
async function loginAdmin(base, email, password) {
  const adminPass = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, password }),
    redirect: 'manual'
  });
  const adminCookie = cookieHeader(adminPass);
  const mfaPage = await fetch(`${base}/admin/mfa`, { headers: { cookie: adminCookie } });
  const mfaHtml = await mfaPage.text();
  const codeMatch = mfaHtml.match(/Test login code \(this computer only\): <strong>(\d{6})<\/strong>/);
  if (!codeMatch) {
    return { status: adminPass.status, cookie: '', mfaStatus: mfaPage.status };
  }
  const mfaPost = await fetch(`${base}/admin/mfa`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: adminCookie },
    body: new URLSearchParams({ code: codeMatch[1] }),
    redirect: 'manual'
  });
  const staffCookie = [adminCookie, cookieHeader(mfaPost)].filter(Boolean).join('; ');
  return {
    status: mfaPost.status,
    location: mfaPost.headers.get('location'),
    cookie: staffCookie
  };
}

test('field app is isolated from the public site and CRM', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = await fetch(`${base}/field/login`);
  assert.equal(login.status, 200);
  const html = await login.text();
  assert.match(html, /Sign in/);
  assert.match(html, /class="fl-badge" src="\/images\/shave-ice-mark\.png"/);
  assert.match(html, /Remember me for 14 days/);
  assert.match(html, /id="install-help"/);
  assert.match(html, /Put this app on your phone/);
  assert.doesNotMatch(html, /href="\/admin"/);
  assert.doesNotMatch(html, /href="\/"/);
  const home = await fetch(`${base}/field`, { redirect: 'manual' });
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/field/login');
});

test('remember me keeps a field session for 14 days until sign out', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const sessionOnly = await loginField(base, 'field@solomonrise.org', 'demo123');
  assert.equal(sessionOnly.status, 302);
  assert.doesNotMatch(sessionOnly.setCookie, /Expires=/);

  const remembered = await loginField(base, 'field@solomonrise.org', 'demo123', true);
  assert.equal(remembered.status, 302);
  assert.match(remembered.setCookie, /Expires=/);
  const expiresMatch = remembered.setCookie.match(/Expires=([^;]+)/);
  assert.ok(expiresMatch);
  const remainingMs = Date.parse(expiresMatch[1]) - Date.now();
  assert.ok(remainingMs > 13 * 24 * 60 * 60 * 1000);
  assert.ok(remainingMs < 15 * 24 * 60 * 60 * 1000);
  const stillIn = await fetch(`${base}/field`, { headers: { cookie: remembered.cookie } });
  assert.equal(stillIn.status, 200);

  const logout = await fetch(`${base}/field/logout`, {
    headers: { cookie: remembered.cookie },
    redirect: 'manual'
  });
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.get('location'), '/field/login');
  assert.match(sidCookie(logout), /Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  const afterOut = await fetch(`${base}/field`, {
    headers: { cookie: remembered.cookie },
    redirect: 'manual'
  });
  assert.equal(afterOut.status, 302);
  assert.equal(afterOut.headers.get('location'), '/field/login');
});

test('field login, idempotent sync, conflicts, and approved totals', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const first = await loginField(base, 'field@solomonrise.org', 'demo123');
  assert.equal(first.status, 302);
  assert.equal(first.location, '/field');
  assert.ok(first.cookie);

  const fieldHome = await fetch(`${base}/field`, { headers: { cookie: first.cookie } });
  assert.equal(fieldHome.status, 200);
  const fieldHtml = await fieldHome.text();
  assert.match(fieldHtml, />New log</);
  assert.match(fieldHtml, />Sync</);
  assert.doesNotMatch(fieldHtml, /connection-status|Checking…/);
  assert.match(fieldHtml, /View past 10 logs/);
  assert.match(fieldHtml, /field\.css\?v=field-actions-2/);
  assert.match(fieldHtml, /field\.js\?v=field-instant-sync-1/);
  assert.match(fieldHtml, /data-field-staff-id="2"/);
  assert.match(fieldHtml, /<details id="past-logs-panel">/);
  assert.match(fieldHtml, /Log out/);
  assert.match(fieldHtml, /id="install-help"/);
  assert.match(fieldHtml, /Put this app on your phone/);
  const recordPage = await fetch(`${base}/field/record`, { headers: { cookie: first.cookie } });
  const recordHtml = await recordPage.text();
  assert.doesNotMatch(recordHtml, /connection-status|Checking…/);
  assert.match(recordHtml, /People helped/);
  assert.match(recordHtml, /Hours at this visit/);
  assert.match(recordHtml, /Money was collected/);
  assert.match(recordHtml, /type="date"/);
  assert.doesNotMatch(recordHtml, /People working here/);
  assert.doesNotMatch(recordHtml, /Money this month/);
  assert.doesNotMatch(recordHtml, /<datalist/);
  assert.match(recordHtml, /id="project-suggest"/);
  assert.match(recordHtml, /id="place-catalog"/);
  assert.match(recordHtml, /Use my location/);
  assert.match(recordHtml, /name="project_name"/);
  assert.doesNotMatch(fieldHtml, /href="\/admin"/);
  assert.doesNotMatch(fieldHtml, /href="\/"/);

  const fieldScript = await (await fetch(`${base}/js/field.js?v=field-instant-sync-1`)).text();
  assert.match(fieldScript, /saved_at/);
  assert.match(fieldScript, /rows = rows\.slice\(0, 10\)/);
  assert.match(fieldScript, /Sync successful\./);

  const crm = await fetch(`${base}/admin/prospects`, {
    headers: { cookie: first.cookie },
    redirect: 'manual'
  });
  assert.equal(crm.status, 302);
  assert.equal(crm.headers.get('location'), '/field');

  const boot = await fetch(`${base}/field/api/bootstrap`, { headers: { cookie: first.cookie } });
  assert.equal(boot.status, 200);
  const lists = await boot.json();
  const projectId = lists.projects[0].project_id;
  const communityId = lists.communities[0].community_id;
  const clientId = crypto.randomUUID();
  const payload = {
    entries: [{
      client_id: clientId,
      project_id: projectId,
      community_id: communityId,
      entry_date: '2026-12-01',
      people_served: 2,
      employees: 1,
      hours_worked: 4,
      monthly_revenue: 10,
      currency: 'SBD',
      note: 'first visit'
    }]
  };
  const streamAdmin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  const deniedStream = await fetch(`${base}/admin/entries/events`, {
    headers: { cookie: first.cookie }, redirect: 'manual'
  });
  assert.equal(deniedStream.status, 302);
  const streamController = new AbortController();
  const streamTimeout = setTimeout(() => streamController.abort(), 5000);
  const stream = await fetch(`${base}/admin/entries/events`, {
    headers: { cookie: streamAdmin.cookie }, signal: streamController.signal
  });
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const streamReader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await streamReader.read()).value), /event: ready/);
  const syncOnce = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: first.cookie },
    body: JSON.stringify(payload)
  });
  assert.equal(syncOnce.status, 200);
  const onceBody = await syncOnce.json();
  assert.match(new TextDecoder().decode((await streamReader.read()).value), /event: entries/);
  await streamReader.cancel();
  streamController.abort();
  clearTimeout(streamTimeout);
  assert.equal(onceBody.results[0].status, 'saved');
  const entryId = onceBody.results[0].entry_id;

  const syncTwice = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: first.cookie },
    body: JSON.stringify(payload)
  });
  const twiceBody = await syncTwice.json();
  assert.equal(twiceBody.results[0].entry_id, entryId);

  const db = getDb();
  const dupes = await db('field_entry').where({ client_id: clientId });
  assert.equal(dupes.length, 1);

  const syncHours = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: first.cookie },
    body: JSON.stringify({
      entries: [{
        client_id: clientId,
        project_id: projectId,
        community_id: communityId,
        entry_date: '2026-12-01',
        people_served: 2,
        employees: 1,
        hours_worked: 7,
        monthly_revenue: 10,
        currency: 'SBD',
        note: 'first visit'
      }]
    })
  });
  assert.equal(syncHours.status, 200);
  const hoursBody = await syncHours.json();
  assert.equal(hoursBody.results[0].status, 'saved');
  assert.equal(hoursBody.results[0].entry_id, entryId);
  assert.equal(hoursBody.results[0].review_status, 'pending');
  const updatedRows = await db('field_entry').where({ client_id: clientId });
  assert.equal(updatedRows.length, 1);
  assert.equal(Number(updatedRows[0].hours_worked), 7);

  let other = await db('staff').where({ email: 'field2@solomonrise.org' }).first();
  if (!other) {
    await db('staff').insert({
      email: 'field2@solomonrise.org',
      first_name: 'Second',
      last_name: 'Field',
      role: 'field',
      active: true,
      mfa_enrolled: false,
      password_hash: await bcrypt.hash('demo123', 10)
    });
  }
  const second = await loginField(base, 'field2@solomonrise.org', 'demo123');
  const otherSync = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: second.cookie },
    body: JSON.stringify({
      entries: [{
        client_id: crypto.randomUUID(),
        project_id: projectId,
        community_id: communityId,
        entry_date: '2026-12-01',
        people_served: 5,
        hours_worked: 2,
        note: 'other visit'
      }]
    })
  });
  assert.equal(otherSync.status, 200);
  const conflicts = await db('field_conflict').where({ status: 'open' });
  assert.ok(conflicts.length >= 1);

  // Reads the displayed people-served metric from the impact page HTML.
  function peopleServed(html) {
    const match = html.match(/<p class="stat-number">([\d.]+)<\/p>\s*<p>people served<\/p>/);
    return match ? Number(match[1]) : 0;
  }
  const before = peopleServed(await (await fetch(`${base}/impact`)).text());

  const demo = await db('staff').where({ email: 'demo@solomonrise.org' }).first();
  await db('field_entry').where({ entry_id: entryId }).update({
    review_status: 'approved',
    reviewed_by: demo.staff_id,
    reviewed_at: new Date()
  });
  const after = peopleServed(await (await fetch(`${base}/impact`)).text());
  assert.equal(after, before + 2);
  const home = await fetch(base);
  assert.match(await home.text(), /people served/);

  const lockedSync = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: first.cookie },
    body: JSON.stringify({
      entries: [{
        client_id: clientId,
        project_id: projectId,
        community_id: communityId,
        entry_date: '2026-12-01',
        people_served: 2,
        employees: 1,
        hours_worked: 9,
        monthly_revenue: 10,
        currency: 'SBD',
        note: 'first visit'
      }]
    })
  });
  assert.equal(lockedSync.status, 200);
  const lockedBody = await lockedSync.json();
  assert.equal(lockedBody.results[0].status, 'locked');
  assert.equal(lockedBody.results[0].review_status, 'approved');
  const lockedRows = await db('field_entry').where({ client_id: clientId });
  assert.equal(lockedRows.length, 1);
  assert.equal(Number(lockedRows[0].hours_worked), 7);

  const namedId = crypto.randomUUID();
  const namedSync = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: first.cookie },
    body: JSON.stringify({
      entries: [{
        client_id: namedId,
        project_name: 'New well at the school',
        place_name: 'Tulagi',
        entry_date: '2026-12-02',
        people_served: 3,
        hours_worked: 1,
        latitude: -9.1031,
        longitude: 160.1482,
        note: 'typed names'
      }]
    })
  });
  assert.equal(namedSync.status, 200);
  const namedBody = await namedSync.json();
  assert.equal(namedBody.results[0].status, 'saved');
  const namedRow = await db('field_entry as e')
    .leftJoin('project as p', 'p.project_id', 'e.project_id')
    .leftJoin('community as c', 'c.community_id', 'e.community_id')
    .where('e.client_id', namedId)
    .select('e.*', 'p.project_name', 'c.community_name')
    .first();
  assert.equal(namedRow.review_status, 'pending');
  assert.equal(namedRow.project_name, 'New well at the school');
  assert.equal(namedRow.community_name, 'Tulagi');
  assert.ok(namedRow.latitude);

  const adminPass = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'demo@solomonrise.org', password: 'demo123' }),
    redirect: 'manual'
  });
  assert.equal(adminPass.status, 302);
  const adminCookie = cookieHeader(adminPass);
  const mfaPage = await fetch(`${base}/admin/mfa`, { headers: { cookie: adminCookie } });
  const mfaHtml = await mfaPage.text();
  const codeMatch = mfaHtml.match(/Test login code \(this computer only\): <strong>(\d{6})<\/strong>/);
  assert.ok(codeMatch);
  const mfaPost = await fetch(`${base}/admin/mfa`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: adminCookie },
    body: new URLSearchParams({ code: codeMatch[1] }),
    redirect: 'manual'
  });
  const staffCookie = [adminCookie, cookieHeader(mfaPost)].filter(Boolean).join('; ');
  const fieldPerson = await db('staff').where({ email: 'field@solomonrise.org' }).first();
  const paginationRows = Array.from({ length: 11 }, (_, index) => ({
    client_id: crypto.randomUUID(),
    project_id: projectId,
    community_id: communityId,
    recorded_by: fieldPerson.staff_id,
    entry_date: '2026-12-03',
    entry_type: 'visit',
    people_served: index + 1,
    hours_worked: 1,
    review_status: 'pending'
  }));
  await db('field_entry').insert(paginationRows);
  const entriesPage = await fetch(`${base}/admin/entries`, { headers: { cookie: staffCookie } });
  assert.equal(entriesPage.status, 200);
  assert.equal(entriesPage.headers.get('cache-control'), 'no-store');
  const entriesHtml = await entriesPage.text();
  assert.equal((entriesHtml.match(/data-entry-id=/g) || []).length, 10);
  assert.match(entriesHtml, /Page 1 of [2-9]/);
  assert.match(entriesHtml, /admin-entries\.js\?v=live-entry-list-2/);
  const entryCheck = await fetch(`${base}/admin/entries?status=pending&check=1`, {
    headers: { cookie: staffCookie, accept: 'application/json' }
  });
  assert.equal(entryCheck.status, 200);
  const entryCheckBody = await entryCheck.json();
  assert.ok(entryCheckBody.total >= 11);
  assert.ok(entryCheckBody.latest_entry_id > 0);
  const inquiries = await fetch(`${base}/admin/prospects`, { headers: { cookie: staffCookie } });
  const inquiriesHtml = await inquiries.text();
  assert.match(inquiriesHtml, /Launch field app/);
  assert.match(inquiriesHtml, /class="sf-logout"/);
  assert.match(inquiriesHtml, /Potential partners/);
  assert.match(inquiriesHtml, /Audit log/);
  assert.match(inquiriesHtml, /admin-tables\.js\?v=ten-rows-1/);
  assert.doesNotMatch(inquiriesHtml, /sf-appnav[\s\S]*Log out/);
});

test('admin can list, edit, and publish a page; field and editor cannot', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const field = await loginField(base, 'field@solomonrise.org', 'demo123');
  assert.equal(field.status, 302);
  assert.ok(field.cookie);
  const fieldPages = await fetch(`${base}/admin/pages`, {
    headers: { cookie: field.cookie },
    redirect: 'manual'
  });
  assert.equal(fieldPages.status, 302);
  assert.equal(fieldPages.headers.get('location'), '/field');
  const fieldCreate = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: field.cookie },
    body: new URLSearchParams({ name: 'Night test', slug: `blocked-${Date.now()}` }),
    redirect: 'manual'
  });
  assert.equal(fieldCreate.status, 302);
  assert.equal(fieldCreate.headers.get('location'), '/field');

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.equal(admin.status, 302);
  assert.ok(admin.cookie);

  const list = await fetch(`${base}/admin/pages`, { headers: { cookie: admin.cookie } });
  assert.equal(list.status, 200);
  const listHtml = await list.text();
  assert.match(listHtml, /Work/);
  assert.match(listHtml, /Contact/);
  assert.match(listHtml, /New page/);

  const edit = await fetch(`${base}/admin/pages/work`, { headers: { cookie: admin.cookie } });
  assert.equal(edit.status, 200);
  assert.match(await edit.text(), /Edit (Our )?Work/);

  const work = await fetch(`${base}/work`);
  assert.equal(work.status, 200);

  const editorEmail = `editor-${Date.now()}@solomonrise.org`;
  await getDb()('staff').insert({
    email: editorEmail,
    first_name: 'Page',
    last_name: 'Editor',
    role: 'editor',
    active: true,
    mfa_enrolled: false,
    password_hash: await bcrypt.hash('demo123', 10)
  });
  const editor = await loginAdmin(base, editorEmail, 'demo123');
  assert.equal(editor.status, 302);
  assert.ok(editor.cookie);
  const editorPages = await fetch(`${base}/admin/pages`, {
    headers: { cookie: editor.cookie },
    redirect: 'manual'
  });
  assert.equal(editorPages.status, 403);
  assert.match(await editorPages.text(), /You do not have access/);

  const nightName = `Night test ${Date.now()}`;
  const created = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ name: nightName }),
    redirect: 'manual'
  });
  assert.equal(created.status, 302);
  const nightSlug = created.headers.get('location').replace('/admin/pages/', '');
  assert.match(nightSlug, /^night-test-/);
  const live = await fetch(`${base}/${nightSlug}`);
  assert.equal(live.status, 200);
  assert.match(await live.text(), /Night test/);
});

test('approving an entry returns to the list with a success notice', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const db = getDb();
  const fieldStaff = await db('staff').where({ email: 'field@solomonrise.org' }).first();
  const project = await db('project').first();
  assert.ok(fieldStaff);
  assert.ok(project);
  const inserted = await db('field_entry').insert({
    project_id: project.project_id,
    recorded_by: fieldStaff.staff_id,
    entry_date: '2026-12-02',
    entry_type: 'visit',
    people_served: 4,
    hours_worked: 2,
    review_status: 'pending',
    client_id: crypto.randomUUID()
  });
  const entryId = inserted[0];
  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const review = await fetch(`${base}/admin/entries/${entryId}/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ review_status: 'approved' }),
    redirect: 'manual'
  });
  assert.equal(review.status, 302);
  assert.equal(review.headers.get('location'), '/admin/entries');
  const listCookie = [admin.cookie, cookieHeader(review)].filter(Boolean).join('; ');
  const list = await fetch(`${base}/admin/entries`, { headers: { cookie: listCookie } });
  assert.equal(list.status, 200);
  const html = await list.text();
  assert.match(html, /<dialog class="sf-notice" open>/);
  assert.match(html, /Entry approved/);
  const row = await db('field_entry').where({ entry_id: entryId }).first();
  assert.equal(row.review_status, 'approved');
  const demo = await db('staff').where({ email: 'demo@solomonrise.org' }).first();
  const event = await db('audit_log')
    .where({ record_type: 'entry', record_id: entryId, action_name: 'Approved entry' })
    .first();
  assert.ok(event);
  assert.equal(String(event.staff_id), String(demo.staff_id));
  const entryPage = await fetch(`${base}/admin/entries/${entryId}`, { headers: { cookie: admin.cookie } });
  assert.equal(entryPage.status, 200);
  const entryHtml = await entryPage.text();
  assert.match(entryHtml, /Approved entry/);
  assert.match(entryHtml, /<summary>History<\/summary>/);
  const auditPage = await fetch(`${base}/admin/audit`, { headers: { cookie: admin.cookie } });
  assert.equal(auditPage.status, 200);
  const auditHtml = await auditPage.text();
  assert.match(auditHtml, /Approved entry/);
  assert.match(auditHtml, /href="\/admin\/audit" aria-current="page"/);
});

test('editors cannot open the audit log page', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const editorEmail = `editor-audit-${Date.now()}@solomonrise.org`;
  await getDb()('staff').insert({
    email: editorEmail,
    first_name: 'Audit',
    last_name: 'Editor',
    role: 'editor',
    active: true,
    mfa_enrolled: false,
    password_hash: await bcrypt.hash('demo123', 10)
  });
  const editor = await loginAdmin(base, editorEmail, 'demo123');
  assert.ok(editor.cookie);
  const page = await fetch(`${base}/admin/audit`, {
    headers: { cookie: editor.cookie },
    redirect: 'manual'
  });
  assert.equal(page.status, 403);
});

test('approved visits plot on the impact map from the place name', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const field = await loginField(base, 'field@solomonrise.org', 'demo123');
  const boot = await fetch(`${base}/field/api/bootstrap`, { headers: { cookie: field.cookie } });
  const lists = await boot.json();
  const honiara = lists.communities.find(row => row.community_name === 'Honiara');
  const project = lists.projects.find(row => row.project_name === 'School fees') || lists.projects[0];
  assert.ok(honiara);
  assert.ok(project);
  const clientId = crypto.randomUUID();
  const saved = await fetch(`${base}/field/api/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: field.cookie },
    body: JSON.stringify({
      entries: [{
        client_id: clientId,
        project_id: project.project_id,
        community_id: honiara.community_id,
        place_name: 'Honiara',
        project_name: project.project_name,
        entry_date: '2026-12-02',
        people_served: 6,
        hours_worked: 2
      }]
    })
  });
  assert.equal(saved.status, 200);
  const db = getDb();
  const entry = await db('field_entry').where({ client_id: clientId }).first();
  assert.equal(entry.latitude, null);
  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  const review = await fetch(`${base}/admin/entries/${entry.entry_id}/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ review_status: 'approved' }),
    redirect: 'manual'
  });
  assert.equal(review.status, 302);
  const impact = await fetch(`${base}/impact`);
  const html = await impact.text();
  assert.match(html, /data-latitude="-9\.445/);
  assert.match(html, /data-longitude="159\.97/);
  assert.match(html, /Honiara/);
  const after = await fetch(`${base}/field/api/bootstrap`, { headers: { cookie: field.cookie } });
  const reviews = (await after.json()).reviews || [];
  const mine = reviews.find(row => String(row.client_id) === clientId);
  assert.ok(mine);
  assert.equal(mine.review_status, 'approved');
});

test('impact highlight JSON is parsed from a Gemini fence', () => {
  const highlights = require('../src/impact-highlight');
  const parsed = highlights.parseHighlightJson(`
\`\`\`json
{"highlight":"Families in Honiara received school fee support this month. Local staff recorded the visit so donors can see the work."}
\`\`\`
`);
  assert.match(parsed.highlight, /school fee support/);
});

test('draftImpactHighlight includes visit facts and privacy rules', async () => {
  const highlights = require('../src/impact-highlight');
  let prompt = '';
  const drafted = await highlights.draftImpactHighlight({
    apiKey: 'test-key',
    fetchImpl: async (_url, init) => {
      prompt = JSON.parse(init.body).contents[0].parts[0].text;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{ text: '{"highlight":"School fee support reached six people in Honiara. Staff recorded two hours of work on this visit."}' }]
            }
          }]
        })
      };
    },
    entry: {
      project_name: 'School fees',
      project_kind: 'project',
      place: 'Honiara',
      people_served: 6,
      hours_worked: 2,
      note: 'Mary said the tank was leaking after the rain.'
    }
  });
  assert.match(drafted.highlight, /School fee support/);
  assert.match(prompt, /School fees/);
  assert.match(prompt, /Honiara/);
  assert.match(prompt, /Mary said the tank was leaking after the rain/);
  assert.match(prompt, /Do not use personal names/);
  assert.match(prompt, /Do not copy the field note verbatim/);
});

test('staff can draft and save an impact highlight', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  const highlights = require('../src/impact-highlight');
  const originalDraft = highlights.draftImpactHighlight;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';
  highlights.draftImpactHighlight = async (options) => {
    assert.match(options.entry.note || '', /tank was leaking/);
    assert.match(options.entry.project_name || '', /School fees/);
    return {
      highlight: 'School fee support reached six people in Honiara. Staff completed two hours of work on this visit.'
    };
  };
  t.after(() => {
    highlights.draftImpactHighlight = originalDraft;
    if (previousKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const db = getDb();
  const fieldStaff = await db('staff').where({ email: 'field@solomonrise.org' }).first();
  const project = await db('project').where({ project_name: 'School fees' }).first() || await db('project').first();
  const honiara = await db('community').where({ community_name: 'Honiara' }).first();
  assert.ok(fieldStaff);
  assert.ok(project);
  const privateNote = 'Mary said the tank was leaking after the rain.';
  const inserted = await db('field_entry').insert({
    project_id: project.project_id,
    community_id: honiara ? honiara.community_id : null,
    recorded_by: fieldStaff.staff_id,
    entry_date: '2026-12-03',
    entry_type: 'visit',
    people_served: 6,
    hours_worked: 2,
    note: privateNote,
    reported_place: 'Honiara',
    review_status: 'pending',
    client_id: crypto.randomUUID()
  });
  const entryId = inserted[0];
  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);

  const page = await fetch(`${base}/admin/entries/${entryId}`, { headers: { cookie: admin.cookie } });
  assert.equal(page.status, 200);
  const adminHtml = await page.text();
  assert.match(adminHtml, /Public highlight/);
  assert.match(adminHtml, />Draft highlight</);
  assert.match(adminHtml, /Mary said the tank was leaking after the rain/);

  delete process.env.GEMINI_API_KEY;
  const missing = await fetch(`${base}/admin/entries/${entryId}/draft-highlight`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(missing.status, 302);
  assert.equal(missing.headers.get('location'), `/admin/entries/${entryId}?error=nokey`);
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';

  const draft = await fetch(`${base}/admin/entries/${entryId}/draft-highlight`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(draft.status, 302);
  assert.equal(draft.headers.get('location'), `/admin/entries/${entryId}`);
  let row = await db('field_entry').where({ entry_id: entryId }).first();
  assert.match(row.public_highlight, /School fee support reached six people/);

  const saved = await fetch(`${base}/admin/entries/${entryId}/save-highlight`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      public_highlight: 'School fee support reached six people in Honiara. Local staff spent two hours on the visit.'
    }),
    redirect: 'manual'
  });
  assert.equal(saved.status, 302);
  const review = await fetch(`${base}/admin/entries/${entryId}/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ review_status: 'approved' }),
    redirect: 'manual'
  });
  assert.equal(review.status, 302);

  // Handles impact page.
  const impactPage = async () => (await fetch(`${base}/impact`)).text();
  const highlight = /School fee support reached six people in Honiara/;
  assert.doesNotMatch(await impactPage(), highlight);
  const consentToken = adminHtml.match(/name="consent_token" value="([^"]+)"/)[1];
  // Handles consent.
  const consent = (fields) => fetch(`${base}/admin/entries/${entryId}/consent`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    body: new URLSearchParams({ consent_token: consentToken, ...fields }),
    redirect: 'manual'
  });
  const record = {
    action: 'record', person_name: 'Test subject', consent_date: '2026-04-10',
    is_child: 'no', confirmed: 'yes'
  };
  assert.equal((await consent({ ...record, kind: 'story', consent_token: 'invalid' })).status, 403);
  assert.equal((await consent({ ...record, kind: 'story' })).status, 303);
  assert.match(await impactPage(), highlight);
  assert.doesNotMatch(await impactPage(), /Mary said the tank was leaking/);

  const fileName = `consent-${crypto.randomUUID()}.jpg`;
  const fixturePath = path.join(__dirname, '../public/uploads/field', fileName);
  fs.writeFileSync(fixturePath, Buffer.from([255, 216, 255, 217]));
  t.after(() => fs.unlinkSync(fixturePath));
  const [photoId] = await db('entry_photo').insert({
    entry_id: entryId, photo_order: 1, photo_file_key: '/uploads/field/' + fileName
  });
  const photoUrl = `/impact/photo/${photoId}`;
  assert.equal((await fetch(base + photoUrl)).status, 404);
  const child = { ...record, kind: 'photo', photo_id: photoId, is_child: 'yes' };
  assert.equal((await consent(child)).status, 400);
  assert.equal((await consent({ ...child, guardian_name: 'Test guardian' })).status, 303);
  const publicPhoto = await fetch(base + photoUrl);
  assert.equal(publicPhoto.status, 200);
  assert.equal(publicPhoto.headers.get('cache-control'), 'no-store');
  assert.ok((await impactPage()).includes(photoUrl));
  assert.equal((await consent({ action: 'withdraw', kind: 'story' })).status, 303);
  assert.doesNotMatch(await impactPage(), highlight);
  assert.equal((await fetch(base + photoUrl)).status, 200);
  assert.equal((await consent({ action: 'withdraw', kind: 'photo', photo_id: photoId })).status, 303);
  assert.ok(!(await impactPage()).includes(photoUrl));
  assert.equal((await fetch(base + photoUrl)).status, 404);
  assert.equal((await fetch(base + '/uploads/field/' + fileName)).status, 404);
  assert.equal((await fetch(`${base}/admin/entries/${entryId}/photos/${photoId}`, {
    headers: { cookie: admin.cookie }
  })).status, 200);
});

test('Gemini partner JSON is parsed and normalized', () => {
  const partners = require('../src/partners');
  const rows = partners.parsePartnersJson(`
\`\`\`json
{"partners":[{"name":" WaterAid ","website":"wateraid.org","location":"Pacific","mission":"WASH","alignment":"water","partnership_idea":"stations","contact_hint":"partnerships page"}]}
\`\`\`
`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'WaterAid');
  assert.equal(rows[0].website, 'https://wateraid.org');
  const empty = partners.parsePartnersJson('{"partners":[]}');
  assert.equal(empty.length, 0);
});

test('suggestPartners reads Gemini candidate text', async () => {
  const partners = require('../src/partners');
  const found = await partners.suggestPartners({
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: '{"partners":[{"name":"A","website":"https://a.org","location":"x","mission":"m","alignment":"a","partnership_idea":"p","contact_hint":"c"}]}'
            }]
          }
        }]
      })
    })
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'A');
});

test('extractText joins part.text from alternate response shapes', () => {
  const partners = require('../src/partners');
  assert.equal(partners.extractText({
    candidates: [{ content: { parts: [{ text: 'alpha' }, { text: 'beta' }] } }]
  }), 'alpha\nbeta');
  assert.equal(partners.extractText({
    candidates: [{ parts: [{ text: '{"partners":[]}' }] }]
  }), '{"partners":[]}');
  assert.equal(partners.extractText({ parts: [{ text: 'root' }] }), 'root');
  assert.equal(partners.extractText({
    candidates: [{ content: [{ text: 'block text' }] }]
  }), 'block text');
});

test('suggestPartners uses JSON only so a free-tier key does not need Search grounding', async () => {
  const partners = require('../src/partners');
  const calls = [];
  const found = await partners.suggestPartners({
    apiKey: 'test-key',
    model: partners.DEFAULT_MODEL,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{ text: '{"partners":[{"name":"Pacific WASH","website":"https://example.org"}]}' }]
            }
          }]
        })
      };
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools, undefined);
  assert.equal(calls[0].generationConfig.temperature, undefined);
  assert.equal(calls[0].generationConfig.responseMimeType, 'application/json');
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Pacific WASH');
});

test('suggestPartners throws empty_partners when the JSON response is empty', async () => {
  const partners = require('../src/partners');
  let calls = 0;
  await assert.rejects(
    () => partners.suggestPartners({
      apiKey: 'test-key',
      model: partners.DEFAULT_MODEL,
      fetchImpl: async (url, init) => {
        calls += 1;
        const body = JSON.parse(init.body);
        assert.equal(body.tools, undefined);
        return {
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [{}] } }] })
        };
      }
    }),
    (err) => err && err.code === 'empty_partners'
  );
  assert.equal(calls, 1);
});

test('suggestPartners retries gemini-3.1-flash-lite when gemini-3.5-flash-lite is missing', async () => {
  const partners = require('../src/partners');
  assert.equal(partners.DEFAULT_MODEL, 'gemini-3.5-flash-lite');
  const urls = [];
  const found = await partners.suggestPartners({
    apiKey: 'test-key',
    model: partners.DEFAULT_MODEL,
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes('gemini-3.5-flash-lite')) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"partners":[{"name":"Fallback Org"}]}' }] } }]
        })
      };
    }
  });
  assert.equal(found[0].name, 'Fallback Org');
  assert.match(urls[0], /gemini-3.5-flash-lite/);
  assert.match(urls[urls.length - 1], /gemini-3.1-flash-lite/);
});

test('only admins can prospect partners; Gemini results are saved', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  const partners = require('../src/partners');
  const originalSuggest = partners.suggestPartners;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';
  const orgName = `Pacific WASH Alliance ${Date.now()}`;
  partners.suggestPartners = async () => [{
    name: orgName,
    website: 'https://example.org/wash',
    location: 'Honiara',
    mission: 'Clean water',
    alignment: 'Matches basic needs',
    partnership_idea: 'Shared WASH training',
    contact_hint: 'Programs page'
  }];
  t.after(() => {
    partners.suggestPartners = originalSuggest;
    if (previousKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const editorEmail = `editor-partners-${Date.now()}@solomonrise.org`;
  await getDb()('staff').insert({
    email: editorEmail,
    first_name: 'Partner',
    last_name: 'Editor',
    role: 'editor',
    active: true,
    mfa_enrolled: false,
    password_hash: await bcrypt.hash('demo123', 10)
  });
  const editor = await loginAdmin(base, editorEmail, 'demo123');
  assert.ok(editor.cookie);
  const editorPage = await fetch(`${base}/admin/partners`, {
    headers: { cookie: editor.cookie },
    redirect: 'manual'
  });
  assert.equal(editorPage.status, 403);
  const editorInquiries = await fetch(`${base}/admin/prospects`, { headers: { cookie: editor.cookie } });
  assert.doesNotMatch(await editorInquiries.text(), /Potential partners/);

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const page = await fetch(`${base}/admin/partners`, { headers: { cookie: admin.cookie } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Potential partners/);
  assert.match(html, /<button class="sf-btn sf-btn-brand" type="submit">Find partners<\/button>/);

  delete process.env.GEMINI_API_KEY;
  const missingPage = await fetch(`${base}/admin/partners`, { headers: { cookie: admin.cookie } });
  const missingHtml = await missingPage.text();
  assert.match(missingHtml, /does not have a Gemini API key/);
  assert.match(missingHtml, /<button class="sf-btn sf-btn-brand" type="submit">Find partners<\/button>/);
  const missingPost = await fetch(`${base}/admin/partners`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ focus: 'WASH' }),
    redirect: 'manual'
  });
  assert.equal(missingPost.status, 302);
  assert.equal(missingPost.headers.get('location'), '/admin/partners?error=nokey');
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';

  partners.suggestPartners = async () => {
    const err = new Error('empty_partners');
    err.code = 'empty_partners';
    throw err;
  };
  const none = await fetch(`${base}/admin/partners`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ focus: 'WASH in Malaita' }),
    redirect: 'manual'
  });
  assert.equal(none.status, 302);
  assert.equal(none.headers.get('location'), '/admin/partners?error=none&focus=WASH%20in%20Malaita');
  partners.suggestPartners = async () => [{
    name: orgName,
    website: 'https://example.org/wash',
    location: 'Honiara',
    mission: 'Clean water',
    alignment: 'Matches basic needs',
    partnership_idea: 'Shared WASH training',
    contact_hint: 'Programs page'
  }];

  const generated = await fetch(`${base}/admin/partners`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ focus: 'WASH in Malaita' }),
    redirect: 'manual'
  });
  assert.equal(generated.status, 302);
  assert.equal(generated.headers.get('location'), '/admin/partners?saved=1');
  const listed = await fetch(`${base}/admin/partners`, { headers: { cookie: admin.cookie } });
  const listedHtml = await listed.text();
  assert.match(listedHtml, new RegExp(orgName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(listedHtml, /Why they fit/);
  assert.match(listedHtml, /WASH in Malaita/);
  const row = await getDb()('partner_suggestion').where({ organization_name: orgName }).first();
  assert.ok(row);
  assert.equal(row.search_focus, 'WASH in Malaita');
  const cleared = await fetch(`${base}/admin/partners/clear`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(cleared.status, 302);
  assert.equal(cleared.headers.get('location'), '/admin/partners?cleared=1');
  const empty = await getDb()('partner_suggestion').where({ organization_name: orgName }).first();
  assert.equal(empty, undefined);
});

test('page templates expose the builder recipes', () => {
  const templates = require('../src/page-templates');
  assert.ok(templates.TEMPLATES.some(row => row.id === 'programs'));
  const programs = templates.blocksForTemplate('programs', { name: 'Night programs' });
  assert.equal(programs.filter(row => row.block_type === 'pillar').length, 3);
  assert.equal(programs[0].block_type, 'hero');
  assert.equal(programs[0].heading, 'Night programs');
  assert.equal(programs.length, 9);
  assert.equal(templates.slugFromName('School Fees'), 'school-fees');
  assert.equal(templates.slugFromName('  Hello!! World  '), 'hello-world');
});

test('admins can build pages from templates, drafts, photos, and publish', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const field = await loginField(base, 'field@solomonrise.org', 'demo123');
  assert.ok(field.cookie);

  const home = await fetch(base);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /home-page/);

  const workEdit = await fetch(`${base}/admin/pages/work`, { headers: { cookie: admin.cookie } });
  assert.equal(workEdit.status, 200);
  const workHtml = await workEdit.text();
  assert.match(workHtml, /page-builder\.js/);
  assert.match(workHtml, /sf-builder/);
  assert.doesNotMatch(workHtml, /Photo path/);

  const created = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ name: `Builder programs ${Date.now()}`, template: 'programs' }),
    redirect: 'manual'
  });
  assert.equal(created.status, 302);
  const slug = created.headers.get('location').replace('/admin/pages/', '');
  const edit = await fetch(`${base}/admin/pages/${slug}`, { headers: { cookie: admin.cookie } });
  const editHtml = await edit.text();
  assert.match(editHtml, /data-block-type="pillar"/);
  assert.match(editHtml, /Page title/);
  assert.doesNotMatch(editHtml, />Hero</);
  const page = await getDb()('page').where({ page_slug: slug }).first();
  const version = await getDb()('page_version').where({ page_id: page.page_id }).first();
  const seeded = await getDb()('block').where({ page_version_id: version.page_version_id }).orderBy('block_order');
  assert.equal(seeded.length, 9);
  assert.equal(seeded.filter(row => row.block_type === 'pillar').length, 3);

  const liveBefore = await fetch(`${base}/${slug}`);
  assert.match(await liveBefore.text(), /Builder programs/);

  const draftHeading = `Draft heading ${Date.now()}`;
  const saved = await fetch(`${base}/admin/pages/${slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      change_note: 'Builder draft',
      blocks_json: JSON.stringify([
        { block_type: 'kicker', heading: 'Night kicker' },
        { block_type: 'hero', heading: draftHeading, text: 'Lead copy' },
        { block_type: 'stat', heading: '12', text: 'families' },
        { block_type: 'pillar', heading: 'With extra', extra_link: '/contact?type=donor' }
      ])
    }),
    redirect: 'manual'
  });
  assert.equal(saved.status, 302);
  const versions = await getDb()('page_version').where({ page_id: page.page_id }).orderBy('version_number', 'desc');
  assert.equal(versions[0].status, 'draft');
  const stillLive = await fetch(`${base}/${slug}`);
  assert.doesNotMatch(await stillLive.text(), new RegExp(draftHeading));

  const rejected = await fetch(`${base}/admin/pages/${slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      blocks_json: JSON.stringify([
        { block_type: 'pillar', heading: 'Bad photo', photo_file: '/etc/passwd' }
      ])
    }),
    redirect: 'manual'
  });
  assert.equal(rejected.status, 400);

  const jpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wAAAAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI/8AAEQgAAQABAwERAAIRAQMRAf/EABQBAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGcP//Z',
    'base64'
  );
  const upload = new FormData();
  upload.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'tiny.jpg');
  const uploaded = await fetch(`${base}/admin/media`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    body: upload
  });
  assert.equal(uploaded.status, 200);
  const uploadedJson = await uploaded.json();
  assert.match(uploadedJson.file_key, /^\/uploads\/pages\//);
  const mediaRow = await getDb()('site_media').where({ file_key: uploadedJson.file_key }).first();
  assert.deepEqual(mediaRow.file_data, jpeg);

  const notImage = new FormData();
  notImage.append('file', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');
  const badType = await fetch(`${base}/admin/media`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    body: notImage
  });
  assert.equal(badType.status, 400);

  const huge = new FormData();
  huge.append('file', new Blob([Buffer.alloc(5 * 1024 * 1024 + 24)], { type: 'image/jpeg' }), 'huge.jpg');
  const tooBig = await fetch(`${base}/admin/media`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    body: huge
  });
  assert.ok(tooBig.status === 413 || tooBig.status === 400);

  const fieldUpload = await fetch(`${base}/admin/media`, {
    method: 'POST',
    headers: { cookie: field.cookie },
    body: upload,
    redirect: 'manual'
  });
  assert.equal(fieldUpload.status, 302);
  assert.equal(fieldUpload.headers.get('location'), '/field');

  const withPhoto = await fetch(`${base}/admin/pages/${slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      change_note: 'Photo on card',
      blocks_json: JSON.stringify([
        { block_type: 'hero', heading: draftHeading, text: 'Lead copy' },
        { block_type: 'pillar', heading: 'Photo card', photo_file: uploadedJson.file_key, caption: 'A visit', photo_layout: { width: 60, align: 'right', position: 'below' } },
        { block_type: 'pillar', heading: 'Second card', text: 'Beside the first' }
      ])
    }),
    redirect: 'manual'
  });
  assert.equal(withPhoto.status, 302);

  const published = await fetch(`${base}/admin/pages/${slug}/publish`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(published.status, 302);
  const live = await fetch(`${base}/${slug}`);
  const liveHtml = await live.text();
  const livePhoto = await fetch(base + uploadedJson.file_key);
  assert.equal(livePhoto.status, 200);
  assert.equal(livePhoto.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await livePhoto.arrayBuffer()), jpeg);
  assert.equal((await fetch(`${base}/uploads/pages/missing.jpg`)).status, 404);

  const workDraft = await fetch(`${base}/admin/pages/work`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      blocks_json: JSON.stringify([
        { block_type: 'hero', heading: 'Our work', photo_file: uploadedJson.file_key }
      ])
    }),
    redirect: 'manual'
  });
  assert.equal(workDraft.status, 302);
  const workPublish = await fetch(`${base}/admin/pages/work/publish`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(workPublish.status, 302);
  const workPage = await fetch(`${base}/work`);
  assert.ok((await workPage.text()).includes(`src="${uploadedJson.file_key}"`));

  assert.match(liveHtml, new RegExp(draftHeading));
  assert.match(liveHtml, new RegExp(uploadedJson.file_key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(liveHtml, /class="page-cards"/);
  assert.match(liveHtml, /data-count="2"/);
  assert.match(liveHtml, /Second card/);
  assert.match(liveHtml, /<h3>Photo card<\/h3>\s*<figure class="photo page-photo" data-align="right" data-position="below" style="--page-photo-width: 60%"/);
});

test('admins can preview and restore a past page draft without changing the live page', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const field = await loginField(base, 'field@solomonrise.org', 'demo123');
  assert.ok(field.cookie);
  const editorEmail = `history-editor-${Date.now()}@solomonrise.org`;
  await getDb()('staff').insert({
    email: editorEmail,
    first_name: 'History',
    last_name: 'Editor',
    role: 'editor',
    active: true,
    mfa_enrolled: false,
    password_hash: await bcrypt.hash('demo123', 10)
  });
  const editor = await loginAdmin(base, editorEmail, 'demo123');
  assert.ok(editor.cookie);

  const stamp = Date.now();
  const created = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ name: `History page ${stamp}`, template: 'blank' }),
    redirect: 'manual'
  });
  assert.equal(created.status, 302);
  const slug = created.headers.get('location').replace('/admin/pages/', '');
  const firstHeading = `First live ${stamp}`;
  const savedFirst = await fetch(`${base}/admin/pages/${slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      change_note: 'First public copy',
      blocks_json: JSON.stringify([{ block_type: 'hero', heading: firstHeading, text: 'Lead' }])
    }),
    redirect: 'manual'
  });
  assert.equal(savedFirst.status, 302);
  const published = await fetch(`${base}/admin/pages/${slug}/publish`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(published.status, 302);

  const secondHeading = `Second draft ${stamp}`;
  const savedSecond = await fetch(`${base}/admin/pages/${slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      change_note: 'Later draft',
      blocks_json: JSON.stringify([{ block_type: 'hero', heading: secondHeading, text: 'Lead' }])
    }),
    redirect: 'manual'
  });
  assert.equal(savedSecond.status, 302);

  const edit = await fetch(`${base}/admin/pages/${slug}`, { headers: { cookie: admin.cookie } });
  assert.equal(edit.status, 200);
  const editHtml = await edit.text();
  assert.match(editHtml, /Version history/);
  assert.match(editHtml, /Later draft/);
  assert.match(editHtml, /First public copy/);
  assert.match(editHtml, /Demo Admin/);
  assert.match(editHtml, /Visualize this version/);
  assert.match(editHtml, /Restore as new draft/);
  assert.match(editHtml, new RegExp(`/admin/pages/${slug}/preview\\?version=2`));
  assert.doesNotMatch(editHtml, new RegExp(`name="version_number" value="3"`));

  const oldPreview = await fetch(`${base}/admin/pages/${slug}/preview?version=2`, {
    headers: { cookie: admin.cookie }
  });
  assert.equal(oldPreview.status, 200);
  const oldPreviewHtml = await oldPreview.text();
  assert.match(oldPreviewHtml, new RegExp(firstHeading));
  assert.doesNotMatch(oldPreviewHtml, new RegExp(secondHeading));

  const latestPreview = await fetch(`${base}/admin/pages/${slug}/preview`, {
    headers: { cookie: admin.cookie }
  });
  assert.match(await latestPreview.text(), new RegExp(secondHeading));

  const missingPreview = await fetch(`${base}/admin/pages/${slug}/preview?version=99`, {
    headers: { cookie: admin.cookie }
  });
  assert.equal(missingPreview.status, 404);

  const liveBefore = await fetch(`${base}/${slug}`);
  assert.match(await liveBefore.text(), new RegExp(firstHeading));

  const restored = await fetch(`${base}/admin/pages/${slug}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ version_number: '2' }),
    redirect: 'manual'
  });
  assert.equal(restored.status, 302);
  assert.equal(restored.headers.get('location'), `/admin/pages/${slug}?restored=2`);

  const afterRestore = await fetch(`${base}/admin/pages/${slug}?restored=2`, {
    headers: { cookie: admin.cookie }
  });
  const afterHtml = await afterRestore.text();
  assert.match(afterHtml, /Restored version 2 as a new draft/);
  const versions = await getDb()('page_version')
    .join('page', 'page.page_id', 'page_version.page_id')
    .where('page.page_slug', slug)
    .orderBy('page_version.version_number', 'desc');
  assert.equal(versions[0].status, 'draft');
  assert.match(versions[0].change_note, /Restored version 2/);

  const stillLive = await fetch(`${base}/${slug}`);
  const stillLiveHtml = await stillLive.text();
  assert.match(stillLiveHtml, new RegExp(firstHeading));
  assert.doesNotMatch(stillLiveHtml, new RegExp(secondHeading));

  const fieldPreview = await fetch(`${base}/admin/pages/${slug}/preview?version=2`, {
    headers: { cookie: field.cookie },
    redirect: 'manual'
  });
  assert.equal(fieldPreview.status, 302);
  assert.equal(fieldPreview.headers.get('location'), '/field');
  const fieldRestore = await fetch(`${base}/admin/pages/${slug}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: field.cookie },
    body: new URLSearchParams({ version_number: '2' }),
    redirect: 'manual'
  });
  assert.equal(fieldRestore.status, 302);
  assert.equal(fieldRestore.headers.get('location'), '/field');

  const editorPreview = await fetch(`${base}/admin/pages/${slug}/preview?version=2`, {
    headers: { cookie: editor.cookie },
    redirect: 'manual'
  });
  assert.equal(editorPreview.status, 403);
  const editorRestore = await fetch(`${base}/admin/pages/${slug}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: editor.cookie },
    body: new URLSearchParams({ version_number: '2' }),
    redirect: 'manual'
  });
  assert.equal(editorRestore.status, 403);
});

test('staff pay period invoice sums approved hours inside the date range', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const bcrypt = require('bcryptjs');
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const db = getDb();
  const project = await db('project').first();
  assert.ok(project);
  const stamp = Date.now();
  const adaEmail = `ada-invoice-${stamp}@solomonrise.org`;
  const beaEmail = `bea-invoice-${stamp}@solomonrise.org`;
  const passwordHash = await bcrypt.hash('demo123', 10);
  await db('staff').insert([
    {
      email: adaEmail,
      first_name: 'Ada',
      last_name: `Pay${stamp}`,
      role: 'field',
      active: true,
      mfa_enrolled: false,
      password_hash: passwordHash,
      hourly_wage: 25,
      wage_currency: 'SBD'
    },
    {
      email: beaEmail,
      first_name: 'Bea',
      last_name: `Pay${stamp}`,
      role: 'field',
      active: true,
      mfa_enrolled: false,
      password_hash: passwordHash,
      hourly_wage: 10,
      wage_currency: 'SBD'
    }
  ]);
  const ada = await db('staff').where({ email: adaEmail }).first();
  const bea = await db('staff').where({ email: beaEmail }).first();
  await db('field_entry').insert([
    {
      project_id: project.project_id,
      recorded_by: ada.staff_id,
      entry_date: '2031-03-02',
      entry_type: 'visit',
      hours_worked: 4,
      review_status: 'approved',
      client_id: crypto.randomUUID()
    },
    {
      project_id: project.project_id,
      recorded_by: ada.staff_id,
      entry_date: '2031-03-04',
      entry_type: 'visit',
      hours_worked: 2,
      review_status: 'approved',
      client_id: crypto.randomUUID()
    },
    {
      project_id: project.project_id,
      recorded_by: ada.staff_id,
      entry_date: '2031-02-18',
      entry_type: 'visit',
      hours_worked: 10,
      review_status: 'approved',
      client_id: crypto.randomUUID()
    },
    {
      project_id: project.project_id,
      recorded_by: ada.staff_id,
      entry_date: '2031-03-03',
      entry_type: 'visit',
      hours_worked: 8,
      review_status: 'pending',
      client_id: crypto.randomUUID()
    },
    {
      project_id: project.project_id,
      recorded_by: bea.staff_id,
      entry_date: '2031-03-05',
      entry_type: 'visit',
      hours_worked: 3,
      review_status: 'approved',
      client_id: crypto.randomUUID()
    },
    {
      project_id: project.project_id,
      recorded_by: bea.staff_id,
      entry_date: '2031-03-08',
      entry_type: 'visit',
      hours_worked: 7,
      review_status: 'approved',
      client_id: crypto.randomUUID()
    }
  ]);

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);

  const list = await fetch(`${base}/admin/staff`, { headers: { cookie: admin.cookie } });
  assert.equal(list.status, 200);
  const listHtml = await list.text();
  assert.match(listHtml, /href="\/admin\/staff\/invoice"/);
  assert.match(listHtml, /Create Invoice for Pay Period/);
  assert.doesNotMatch(listHtml, new RegExp(`/admin/staff/${ada.staff_id}/invoice`));

  const blank = await fetch(`${base}/admin/staff/invoice`, { headers: { cookie: admin.cookie } });
  assert.equal(blank.status, 200);
  const blankHtml = await blank.text();
  assert.match(blankHtml, /Create invoice/);
  assert.doesNotMatch(blankHtml, /Grand total/);
  assert.doesNotMatch(blankHtml, /No approved hours/);

  const page = await fetch(`${base}/admin/staff/invoice?start=2031-03-01&end=2031-03-07`, {
    headers: { cookie: admin.cookie }
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  const adaName = `Ada Pay${stamp}`;
  const beaName = `Bea Pay${stamp}`;
  assert.match(html, new RegExp(`${adaName}[\\s\\S]*?>6<[\\s\\S]*?25 SBD[\\s\\S]*?150 SBD`));
  assert.match(html, new RegExp(`${beaName}[\\s\\S]*?>3<[\\s\\S]*?10 SBD[\\s\\S]*?30 SBD`));
  assert.match(html, /Export to CSV/);
  assert.match(html, /name="extra_amount"/);
  const adjustment = await fetch(`${base}/admin/staff/invoice/adjustment`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ start: '2031-03-01', end: '2031-03-07', staff_id: String(ada.staff_id), extra_amount: '50.25', note: 'Completion bonus' }), redirect: 'manual'
  });
  assert.equal(adjustment.status, 302);
  const adjusted = await fetch(`${base}/admin/staff/invoice?start=2031-03-01&end=2031-03-07`, { headers: { cookie: admin.cookie } });
  const adjustedHtml = await adjusted.text();
  assert.ok(adjustedHtml.includes("Grand total: 230.25 SBD"), adjustedHtml.match(/Grand total: [^<]*/)?.[0]);
  assert.match(adjustedHtml, /Completion bonus/);
  const csv = await fetch(`${base}/admin/staff/invoice.csv?start=2031-03-01&end=2031-03-07`, { headers: { cookie: admin.cookie } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /staff-invoice-2031-03-01-to-2031-03-07\.csv/);
  const csvText = await csv.text();
  assert.match(csvText, /Ada Pay/);
  assert.match(csvText, /"50\.25","Completion bonus","SBD","200\.25"/);
  assert.match(csvText, /"GRAND TOTAL","2031-03-01","2031-03-07","","","","","","SBD","230.25"/);
  assert.match(html, /Grand total: 180 SBD/);
  assert.doesNotMatch(html, /2031-02-18/);
  assert.doesNotMatch(html, /2031-03-08/);
  assert.doesNotMatch(html, /350 SBD/);

  const empty = await fetch(`${base}/admin/staff/invoice?start=2020-01-01&end=2020-01-02`, {
    headers: { cookie: admin.cookie }
  });
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /No approved hours in this pay period/);
});

test('page names become addresses, menu tabs, visualize back link, and custom pages can be deleted', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);

  const stamp = Date.now();
  const name = `Menu Check ${stamp}`;
  const first = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ name, template: 'blank', in_menu: 'yes' }),
    redirect: 'manual'
  });
  assert.equal(first.status, 302);
  const slug = first.headers.get('location').replace('/admin/pages/', '');
  assert.equal(slug, `menu-check-${stamp}`);

  const second = await fetch(`${base}/admin/pages/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({ name, template: 'blank' }),
    redirect: 'manual'
  });
  assert.equal(second.status, 302);
  assert.equal(second.headers.get('location'), `/admin/pages/${slug}-2`);

  const home = await fetch(base);
  const homeHtml = await home.text();
  assert.match(homeHtml, new RegExp(`href="/${slug}"`));
  assert.match(homeHtml, /Menu Check/);

  const preview = await fetch(`${base}/admin/pages/${slug}/preview`, { headers: { cookie: admin.cookie } });
  assert.equal(preview.status, 200);
  const previewHtml = await preview.text();
  assert.match(previewHtml, /Back to editor/);
  assert.match(previewHtml, new RegExp(`/admin/pages/${slug}`));

  const refuse = await fetch(`${base}/admin/pages/work/delete`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(refuse.status, 400);

  const confirm = await fetch(`${base}/admin/pages/${slug}/delete`, { headers: { cookie: admin.cookie } });
  assert.equal(confirm.status, 200);
  assert.match(await confirm.text(), /Delete Menu Check/);

  const deleted = await fetch(`${base}/admin/pages/${slug}/delete`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(deleted.status, 302);
  assert.equal(deleted.headers.get('location'), '/admin/pages?deleted=1');
  const gone = await fetch(`${base}/${slug}`);
  assert.equal(gone.status, 404);
  const homeAfter = await fetch(base);
  assert.doesNotMatch(await homeAfter.text(), new RegExp(`href="/${slug}"`));
});

test('inquiry draft JSON is parsed', () => {
  const drafts = require('../src/inquiry-draft');
  const parsed = drafts.parseDraftJson(`
\`\`\`json
{"subject":"Thanks Bella","body":"Hey Bella, thanks for reaching out."}
\`\`\`
`);
  assert.equal(parsed.subject, 'Thanks Bella');
  assert.equal(parsed.body, 'Hey Bella, thanks for reaching out.');
});

test('draftInquiryEmail reads Gemini candidate text and includes inquiry facts', async () => {
  const drafts = require('../src/inquiry-draft');
  let prompt = '';
  const drafted = await drafts.draftInquiryEmail({
    apiKey: 'test-key',
    fetchImpl: async (_url, init) => {
      prompt = JSON.parse(init.body).contents[0].parts[0].text;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{ text: '{"subject":"Thanks Bella","body":"Hey Bella, thanks for wanting to support mentoring."}' }]
            }
          }]
        })
      };
    },
    inquiry: {
      first_name: 'Bella',
      country: 'United States',
      inquiry_type: 'volunteer',
      pillars: 'Education',
      supports: 'Mentoring',
      message: 'I would like to mentor students.'
    }
  });
  assert.equal(drafted.subject, 'Thanks Bella');
  assert.match(drafted.body, /Bella/);
  assert.match(prompt, /Bella/);
  assert.match(prompt, /Mentoring/);
  assert.match(prompt, /mentor students/);
  assert.match(prompt, /Education/);
});

test('draftInquiryEmail retries gemini-3.1-flash-lite when gemini-3.5-flash-lite is missing', async () => {
  const drafts = require('../src/inquiry-draft');
  const urls = [];
  const drafted = await drafts.draftInquiryEmail({
    apiKey: 'test-key',
    model: drafts.DEFAULT_MODEL,
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes('gemini-3.5-flash-lite')) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"subject":"Hello","body":"Thanks for writing."}' }] } }]
        })
      };
    },
    inquiry: { first_name: 'Bella' }
  });
  assert.equal(drafted.body, 'Thanks for writing.');
  assert.match(urls[0], /gemini-3.5-flash-lite/);
  assert.match(urls[urls.length - 1], /gemini-3.1-flash-lite/);
});

test('staff can draft and send an inquiry email', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const { getDb } = require('../src/db');
  const drafts = require('../src/inquiry-draft');
  const originalDraft = drafts.draftInquiryEmail;
  const originalSend = app.sendMail;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';
  let sentMail = null;
  drafts.draftInquiryEmail = async (options) => {
    assert.match(options.inquiry.first_name || '', /Bella|Website/);
    return {
      subject: 'Thanks for reaching out',
      body: 'Hey Bella, thanks for wanting to support mentoring. Is there a time we can talk?'
    };
  };
  app.sendMail = async (to, subject, text, options) => {
    sentMail = { to, subject, text, options };
    return true;
  };
  t.after(() => {
    drafts.draftInquiryEmail = originalDraft;
    app.sendMail = originalSend;
    if (previousKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const email = `bella.draft.${Date.now()}@example.com`;
  const db = getDb();
  const now = new Date();
  const newStatus = await db('crm_status').where({ status_name: 'New' }).first();
  const [contactId] = await db('contact').insert({
    first_name: 'Bella',
    last_name: 'Draft',
    email: email,
    country: 'United States'
  });
  const [inquiryId] = await db('inquiry').insert({
    contact_id: contactId,
    inquiry_type: 'volunteer',
    message: 'I would like to mentor students.',
    source_page: '/contact',
    consent_to_contact: true,
    consent_recorded_at: now,
    newsletter: false,
    submitted_at: now
  });
  const [prospectId] = await db('prospect').insert({
    inquiry_id: inquiryId,
    current_status_id: newStatus.crm_status_id
  });
  const mentoring = await db('support_type').where({ support_name: 'Mentoring' }).first();
  const education = await db('pillar').where({ pillar_name: 'Education' }).first();
  if (education) await db('prospect_pillar').insert({ prospect_id: prospectId, pillar_id: education.pillar_id });
  if (mentoring) await db('prospect_support').insert({ prospect_id: prospectId, support_type_id: mentoring.support_type_id });
  const prospect = { prospect_id: prospectId };
  assert.ok(prospect.prospect_id);

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const missingEmail = await fetch(`${base}/admin/prospects/new`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      first_name: 'Noemail',
      last_name: 'Person',
      inquiry_type: 'donor',
      message: 'Hello'
    })
  });
  assert.equal(missingEmail.status, 400);
  const page = await fetch(`${base}/admin/prospects/${prospect.prospect_id}`, { headers: { cookie: admin.cookie } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Drafted email/);
  assert.match(html, />Draft email</);

  delete process.env.GEMINI_API_KEY;
  const missing = await fetch(`${base}/admin/prospects/${prospect.prospect_id}/draft-email`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(missing.status, 302);
  assert.equal(missing.headers.get('location'), `/admin/prospects/${prospect.prospect_id}?error=nokey`);
  process.env.GEMINI_API_KEY = previousKey || 'test-gemini-key';

  const draft = await fetch(`${base}/admin/prospects/${prospect.prospect_id}/draft-email`, {
    method: 'POST',
    headers: { cookie: admin.cookie },
    redirect: 'manual'
  });
  assert.equal(draft.status, 302);
  assert.equal(draft.headers.get('location'), `/admin/prospects/${prospect.prospect_id}`);
  const afterDraft = await fetch(`${base}/admin/prospects/${prospect.prospect_id}`, { headers: { cookie: admin.cookie } });
  const draftHtml = await afterDraft.text();
  assert.match(draftHtml, /Hey Bella, thanks for wanting to support mentoring/);
  assert.match(draftHtml, />Draft again</);

  const sent = await fetch(`${base}/admin/prospects/${prospect.prospect_id}/send-email`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      subject: 'Thanks for reaching out',
      body: 'Hey Bella, thanks for wanting to support mentoring. Is there a time we can talk?'
    }),
    redirect: 'manual'
  });
  assert.equal(sent.status, 302);
  assert.equal(sent.headers.get('location'), `/admin/prospects/${prospect.prospect_id}?sent=1`);
  assert.ok(sentMail);
  assert.equal(sentMail.to, email);
  assert.equal(sentMail.subject, 'Thanks for reaching out');
  assert.match(sentMail.text, /Bella/);
  assert.equal(sentMail.options.replyTo, 'demo@solomonrise.org');

  const afterSend = await fetch(`${base}/admin/prospects/${prospect.prospect_id}?sent=1`, { headers: { cookie: admin.cookie } });
  const sentHtml = await afterSend.text();
  assert.match(sentHtml, /Email sent/);
  assert.match(sentHtml, /Sent email:/);
  assert.match(sentHtml, /Last sent/);
  assert.match(sentHtml, /Contacted/);
  const updated = await getDb()('prospect').where({ prospect_id: prospect.prospect_id }).first();
  assert.ok(updated.email_sent_at);
});

test('inquiry triage JSON is parsed and invalid enums are clamped', () => {
  const triage = require('../src/inquiry-triage');
  const parsed = triage.parseTriageJson(`
\`\`\`json
{"inquiry_type":"grant","pillar":"school","likely_value":"huge","is_spam":"yes","owner_staff_id":3,"reason":"Looks like a funder."}
\`\`\`
`, { inquiry_type: 'donor', pillar: 'Education', likely_value: 'medium' });
  assert.equal(parsed.inquiry_type, 'donor');
  assert.equal(parsed.pillar, 'Education');
  assert.equal(parsed.likely_value, 'medium');
  assert.equal(parsed.is_spam, true);
  assert.equal(parsed.reason, 'Looks like a funder.');
});

test('rule classifier maps donor school inquiries and flags spam', () => {
  const triage = require('../src/inquiry-triage');
  const school = triage.classifyByRules({
    inquiry_type: 'donor',
    message: 'I want to help with school fees and tuition.',
    pillars: ''
  }, [{ staff_id: 4, name: 'Ada', role: 'admin', open_count: 2 }]);
  assert.equal(school.inquiry_type, 'donor');
  assert.equal(school.pillar, 'Education');
  assert.equal(school.likely_value, 'medium');
  assert.equal(school.is_spam, false);
  assert.equal(school.spam_guess, null);
  assert.equal(school.owner_staff_id, 4);
  assert.equal(school.model_name, 'rules');

  const spam = triage.classifyByRules({
    inquiry_type: 'other',
    message: 'Buy crypto now https://a.example https://b.example https://c.example'
  }, [{ staff_id: 4, name: 'Ada', role: 'admin', open_count: 0 }]);
  assert.equal(spam.is_spam, true);
  assert.equal(spam.spam_guess, 'likely');
  assert.equal(spam.likely_value, 'low');
  assert.equal(spam.owner_staff_id, 4);

  const empty = triage.classifyByRules({
    inquiry_type: 'other',
    message: ''
  }, [{ staff_id: 4, name: 'Ada', role: 'admin', open_count: 0 }]);
  assert.equal(empty.is_spam, true);
  assert.equal(empty.spam_guess, 'potential');
  assert.equal(empty.owner_staff_id, 4);
});

test('classifyInquiry reads Gemini candidate text', async () => {
  const triage = require('../src/inquiry-triage');
  const result = await triage.classifyInquiry({
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ text: '{"inquiry_type":"funder","pillar":"Job creation","likely_value":"high","is_spam":false,"owner_staff_id":9,"reason":"Foundation gift."}' }]
          }
        }]
      })
    }),
    inquiry: { inquiry_type: 'donor', message: 'Our foundation can fund jobs.' },
    staff: [{ staff_id: 9, name: 'Bea', role: 'editor', open_count: 0 }]
  });
  assert.equal(result.inquiry_type, 'funder');
  assert.equal(result.pillar, 'Job creation');
  assert.equal(result.likely_value, 'high');
  assert.equal(result.is_spam, false);
  assert.equal(result.owner_staff_id, 9);
  assert.match(result.reason, /Foundation/);

  const fallback = await triage.classifyInquiry({
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ text: '{"inquiry_type":"donor","pillar":"Education","likely_value":"medium","is_spam":false,"owner_staff_id":null,"reason":"No owner given."}' }]
          }
        }]
      })
    }),
    inquiry: { inquiry_type: 'donor', message: 'I can help with school fees.' },
    staff: [{ staff_id: 9, name: 'Bea', role: 'editor', open_count: 1 }]
  });
  assert.equal(fallback.owner_staff_id, 9);
  assert.equal(triage.leastLoadedOwner([{ staff_id: 2, name: 'Flo', role: 'field', open_count: 0 }]), 2);
});

test('contact POST applies triage and staff overrides are logged', async (t) => {
  let sqliteOk = true;
  try {
    require('sqlite3');
  } catch {
    sqliteOk = false;
  }
  if (!sqliteOk) {
    t.skip('sqlite3 native module is not available');
    return;
  }
  const triage = require('../src/inquiry-triage');
  const originalClassify = triage.classifyInquiry;
  const stamp = Date.now();
  const cleanEmail = `triage.clean.${stamp}@example.com`;
  const spamEmail = `triage.spam.${stamp}@example.com`;
  let classifyCalls = 0;
  triage.classifyInquiry = async (options) => {
    classifyCalls += 1;
    const email = (options.inquiry && options.inquiry.email) || '';
    if (email === spamEmail) {
      return {
        inquiry_type: 'other',
        pillar: 'Education',
        likely_value: 'low',
        is_spam: true,
        spam_guess: 'likely',
        owner_staff_id: options.staff && options.staff[0] && options.staff[0].staff_id,
        reason: 'Possible spam',
        model_name: 'mock'
      };
    }
    return {
      inquiry_type: 'funder',
      pillar: 'Job creation',
      likely_value: 'high',
      is_spam: false,
      owner_staff_id: options.staff && options.staff[0] && options.staff[0].staff_id,
      reason: 'Mocked funder',
      model_name: 'mock'
    };
  };
  t.after(() => {
    triage.classifyInquiry = originalClassify;
  });
  await app.ensureTables();
  const { getDb } = require('../src/db');
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });

  const clean = await fetch(`${base}/contact`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      inquiryType: 'donor',
      first_name: 'Triage',
      last_name: `Clean${stamp}`,
      email: cleanEmail,
      country: 'United States',
      message: 'Our foundation can support job creation.',
      consent: 'yes',
      sourcePage: '/contact'
    }),
    redirect: 'manual'
  });
  assert.equal(clean.status, 302);

  const spam = await fetch(`${base}/contact`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      inquiryType: 'other',
      first_name: 'Triage',
      last_name: `Spam${stamp}`,
      email: spamEmail,
      country: 'United States',
      message: 'Buy crypto now',
      consent: 'yes',
      sourcePage: '/contact'
    }),
    redirect: 'manual'
  });
  assert.equal(spam.status, 302);
  assert.ok(classifyCalls >= 2);

  const db = getDb();
  const contact = await db('contact').where({ email: cleanEmail }).first();
  const inquiry = await db('inquiry').where({ contact_id: contact.contact_id }).first();
  assert.equal(inquiry.inquiry_type, 'funder');
  assert.equal(inquiry.likely_value, 'high');
  assert.equal(Boolean(inquiry.is_spam), false);
  const prospect = await db('prospect').where({ inquiry_id: inquiry.inquiry_id }).first();
  const snapshot = await db('inquiry_triage').where({ prospect_id: prospect.prospect_id }).first();
  assert.equal(snapshot.predicted_inquiry_type, 'funder');
  assert.equal(snapshot.predicted_pillar_name, 'Job creation');
  const pillar = await db('prospect_pillar')
    .join('pillar', 'pillar.pillar_id', 'prospect_pillar.pillar_id')
    .where('prospect_pillar.prospect_id', prospect.prospect_id)
    .first();
  assert.equal(pillar.pillar_name, 'Job creation');
  assert.ok(prospect.owner_staff_id);

  const spamContact = await db('contact').where({ email: spamEmail }).first();
  const spamInquiry = await db('inquiry').where({ contact_id: spamContact.contact_id }).first();
  assert.equal(Boolean(spamInquiry.is_spam), true);
  assert.equal(spamInquiry.spam_guess, 'likely');
  const spamProspect = await db('prospect').where({ inquiry_id: spamInquiry.inquiry_id }).first();
  assert.ok(spamProspect.owner_staff_id);

  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  assert.ok(admin.cookie);
  const list = await fetch(`${base}/admin/prospects`, { headers: { cookie: admin.cookie } });
  const listHtml = await list.text();
  assert.match(listHtml, /Triage Clean/);
  assert.match(listHtml, /Triage Spam/);
  assert.match(listHtml, /\(spam likely\)/);
  assert.doesNotMatch(listHtml, /Triage accuracy/);

  const hideSpam = await fetch(`${base}/admin/prospects?spam=hide`, { headers: { cookie: admin.cookie } });
  const hideHtml = await hideSpam.text();
  assert.match(hideHtml, /Triage Clean/);
  assert.doesNotMatch(hideHtml, /Triage Spam/);

  const detail = await fetch(`${base}/admin/prospects/${prospect.prospect_id}`, { headers: { cookie: admin.cookie } });
  const detailHtml = await detail.text();
  assert.match(detailHtml, /Triage/);
  assert.match(detailHtml, /Predicted type/);
  assert.match(detailHtml, /Save triage/);
  assert.match(detailHtml, /edit=name/);
  assert.match(detailHtml, /edit=details/);
  assert.match(detailHtml, /Mark as spam likely/);
  assert.doesNotMatch(detailHtml, /still a guess until you check the message/);
  assert.doesNotMatch(detailHtml, /Suggested owner<\/span>Unassigned/);

  const namePage = await fetch(`${base}/admin/prospects/${prospect.prospect_id}?edit=name`, {
    headers: { cookie: admin.cookie }
  });
  const nameHtml = await namePage.text();
  assert.match(nameHtml, /name="section" value="name"/);
  assert.match(nameHtml, /id="first_name"/);
  const renamed = await fetch(`${base}/admin/prospects/${prospect.prospect_id}/edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      section: 'name',
      first_name: 'Renamed',
      last_name: `Clean${stamp}`
    }),
    redirect: 'manual'
  });
  assert.equal(renamed.status, 302);
  const afterName = await fetch(`${base}/admin/prospects/${prospect.prospect_id}`, { headers: { cookie: admin.cookie } });
  assert.match(await afterName.text(), /Renamed/);

  const changed = await fetch(`${base}/admin/prospects/${prospect.prospect_id}/triage`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: admin.cookie },
    body: new URLSearchParams({
      inquiry_type: 'volunteer',
      pillar: 'Education',
      likely_value: 'low',
      owner_staff_id: String(prospect.owner_staff_id)
    }),
    redirect: 'manual'
  });
  assert.equal(changed.status, 302);
  const overrides = await db('triage_override').where({ prospect_id: prospect.prospect_id }).orderBy('override_id');
  const fields = overrides.map((row) => row.field_name);
  assert.ok(fields.includes('inquiry_type'));
  assert.ok(fields.includes('pillar'));
  assert.ok(fields.includes('likely_value'));
  const typeOverride = overrides.find((row) => row.field_name === 'inquiry_type');
  assert.equal(typeOverride.predicted_value, 'funder');
  assert.equal(typeOverride.actual_value, 'volunteer');
});



test('inquiries expose confirmed deletion to editors and admins, while field users cannot delete', async (t) => {
  const { getDb } = require('../src/db');
  await app.ensureTables();
  const { server, base } = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await app.closeDb();
  });
  const db = getDb();
  const admin = await loginAdmin(base, 'demo@solomonrise.org', 'demo123');
  const field = await loginField(base, 'field@solomonrise.org', 'demo123');
  const status = await db('crm_status').where({ status_name: 'New' }).first();
  const [contactId] = await db('contact').insert({ first_name: 'Delete check', email: `delete-${Date.now()}@example.com` });
  const [inquiryId] = await db('inquiry').insert({ contact_id: contactId, inquiry_type: 'donor', message: 'Test', source_page: '/contact', consent_to_contact: true, consent_recorded_at: new Date() });
  const [id] = await db('prospect').insert({ inquiry_id: inquiryId, current_status_id: status.crm_status_id });
  const detail = await fetch(`${base}/admin/prospects/${id}`, { headers: { cookie: admin.cookie } });
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), new RegExp(`/admin/prospects/${id}/delete`));
  const anonymous = await fetch(`${base}/admin/prospects/${id}/delete`, { method: 'POST', redirect: 'manual' });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/admin');
  const denied = await fetch(`${base}/admin/prospects/${id}/delete`, { method: 'POST', headers: { cookie: field.cookie }, redirect: 'manual' });
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get('location'), '/field');
  const confirmation = await fetch(`${base}/admin/prospects/${id}/delete`, { headers: { cookie: admin.cookie } });
  assert.equal(confirmation.status, 200);
  assert.match(await confirmation.text(), /You cannot undo this/);
  assert.ok(await db('prospect').where({ prospect_id: id }).first());
  const editorEmail = `delete-editor-${Date.now()}@example.com`;
  await db('staff').insert({ first_name: 'Editor', email: editorEmail, role: 'editor', active: true, mfa_enrolled: false, password_hash: await require('bcryptjs').hash('demo123', 10) });
  const editor = await loginAdmin(base, editorEmail, 'demo123');
  assert.ok(editor.cookie);
  const removed = await fetch(`${base}/admin/prospects/${id}/delete`, { method: 'POST', headers: { cookie: editor.cookie }, redirect: 'manual' });
  assert.equal(removed.status, 302);
  assert.equal(removed.headers.get('location'), '/admin/prospects?deleted=1');
  assert.equal(await db('prospect').where({ prospect_id: id }).first(), undefined);
  assert.ok(await db('contact').where({ contact_id: contactId }).first());
  const missing = await fetch(`${base}/admin/prospects/${id}/delete`, { method: 'POST', headers: { cookie: admin.cookie }, redirect: 'manual' });
  assert.equal(missing.status, 404);
});

test('contact limits each normalized email to five daily submissions independently of network', async (t) => {
  await app.ensureTables();
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const email = `daily-limit.${crypto.randomUUID()}@example.com`;
  async function submit(address) {
    return fetch(`${base}/contact`, {
      method: 'POST',
      body: new URLSearchParams({
        first_name: 'Daily', last_name: 'Limit', email: address,
        inquiryType: 'other', message: 'Please contact me.', consent: 'yes'
      }),
      redirect: 'manual'
    });
  }
  for (let i = 0; i < 5; i++) {
    assert.equal((await submit(email)).status, 302);
  }
  const blocked = await submit(` ${email.toUpperCase()} `);
  assert.equal(blocked.status, 303);
  const page = await fetch(`${base}/contact`, {
    headers: { cookie: blocked.headers.get('set-cookie').split(';')[0] }
  });
  assert.match(await page.text(), /same email address each day/);
  // All requests use the same localhost network, including these new senders.
  for (let i = 0; i < 6; i++) {
    assert.equal((await submit(`other.${i}.${email}`)).status, 302);
  }
  const db = require('../src/db').getDb();
  const { reserveDailySlot } = require('../src/inquiry-protection');
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const nextDay = await reserveDailySlot(db, email, tomorrow, 5);
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.count, 1);
});
