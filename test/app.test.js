const { test } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');

async function start() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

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
  assert.match(await page.text(), /Solomon Rise/);
});

test('staff login is shown to anonymous visitors', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = await fetch(`${base}/admin`);
  assert.equal(login.status, 200);
  assert.match(await login.text(), /Staff sign in/);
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
  const mfa = await fetch(`${base}/admin/mfa`, { redirect: 'manual' });
  assert.equal(mfa.status, 302);
  assert.equal(mfa.headers.get('location'), '/admin');
});

test('contact thank-you query still renders the form', async (t) => {
  const { server, base } = await start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const page = await fetch(`${base}/contact?sent=1`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Thank you/);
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
  assert.equal(res.headers.get('location'), '/contact?sent=1');
});
