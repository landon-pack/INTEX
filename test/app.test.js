const { test } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
test('deployment endpoints respond over HTTP', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const live = await fetch(`${base}/health/live`);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: 'live' });
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /INTEX/);
  if (!process.env.DB_HOST) {
    const ready = await fetch(`${base}/health/ready`);
    assert.equal(ready.status, 503);
    assert.deepEqual(await ready.json(), { status: 'not ready' });
  }
});
