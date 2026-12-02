const { test } = require('node:test');
const assert = require('node:assert/strict');
const templates = require('../src/page-templates');

test('slugFromName builds a public address from a page name', () => {
  assert.equal(templates.slugFromName('School Fees'), 'school-fees');
  assert.equal(templates.slugFromName('  Hello!! World  '), 'hello-world');
  assert.equal(templates.slugFromName(''), 'page');
});

test('programs template starts with a page title, not a kicker', () => {
  const programs = templates.blocksForTemplate('programs', { name: 'Night programs' });
  assert.equal(programs[0].block_type, 'hero');
  assert.equal(programs[0].heading, 'Night programs');
  assert.equal(programs.filter(row => row.block_type === 'pillar').length, 3);
  assert.equal(programs.length, 9);
});

test('public chrome injects menu tabs and a back-to-editor link', () => {
  const html = [
    '<header class="home-header">',
    '<nav class="home-primary" aria-label="Primary"><a href="/contact">Contact</a></nav>',
    '<nav aria-label="Footer"><a href="/contact">Contact</a><a href="/donate">Donate</a></nav>',
    '</header>'
  ].join('');
  const out = templates.applyPublicChrome(
    html,
    [{ name: 'Menu Check', path: '/menu-check' }],
    '/',
    'menu-check'
  );
  assert.match(out, /href="\/menu-check"/);
  assert.match(out, /Menu Check/);
  assert.match(out, /Back to editor/);
  assert.match(out, /\/admin\/pages\/menu-check/);
});
