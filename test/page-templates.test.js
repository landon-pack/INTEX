// Checks how starter templates, page addresses, and menu links are generated.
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

test('two columns template seeds two photo cards', () => {
  assert.ok(templates.TEMPLATES.some(row => row.id === 'columns'));
  const columns = templates.blocksForTemplate('columns', { name: 'Clinic visit' });
  assert.equal(columns[0].block_type, 'hero');
  assert.equal(columns[0].heading, 'Clinic visit');
  assert.equal(columns.filter(row => row.block_type === 'pillar').length, 2);
  assert.equal(columns.length, 5);
});

test('groupBlocks puts consecutive photo cards in one group', () => {
  const grouped = templates.groupBlocks([
    { block_type: 'hero', heading: 'Title' },
    { block_type: 'pillar', heading: 'Left' },
    { block_type: 'pillar', heading: 'Right' },
    { block_type: 'body', text: 'Between' },
    { block_type: 'pillar', heading: 'Alone' }
  ]);
  assert.equal(grouped.length, 4);
  assert.equal(grouped[0].kind, 'block');
  assert.equal(grouped[0].block.block_type, 'hero');
  assert.equal(grouped[1].kind, 'pillars');
  assert.equal(grouped[1].blocks.length, 2);
  assert.equal(grouped[1].blocks[0].heading, 'Left');
  assert.equal(grouped[2].kind, 'block');
  assert.equal(grouped[3].kind, 'pillars');
  assert.equal(grouped[3].blocks.length, 1);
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
