// Checks role restrictions, validation, and how record changes affect related data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const knex = require('knex');
const schema = require('../src/schema');
const crud = require('../src/dashboard-crud');
const deleteProspect = require('../src/delete-prospect');

// Creates the temporary database and application instance needed by a test.
async function setup(t) {
    const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true, pool: { min: 1, max: 1 } });
    t.after(() => db.destroy());
    await db.raw('PRAGMA foreign_keys = ON');
    await schema.createAppTables(db);
    await db('staff').insert({ staff_id: 1, first_name: 'Tester', email: 'test@example.com', role: 'admin' });
    await db('pillar').insert({ pillar_id: 1, pillar_name: 'Education' });
    await db('project').insert({ project_id: 1, project_name: 'School', pillar_id: 1, project_kind: 'education' });
    await db('community').insert({ community_id: 1, community_name: 'Town', province: 'Province' });
    await db('project_community').insert({ project_id: 1, community_id: 1 });
    return db;
}
// Handles web.
async function web(t, db) {
    const app = express();
    app.set('view engine', 'ejs');
    app.set('views', path.join(__dirname, '../views'));
    app.use(express.urlencoded({ extended: false }));
    app.use('/admin/records', crud.router(() => db, (req, res, next) => {
        if (!req.headers['x-role']) return res.sendStatus(401);
        req.staff = { staff_id: 1, name: 'Tester', role: req.headers['x-role'] };
        next();
    }));
    app.use((err, req, res, next) => res.status(err.status || 500).send(err.message));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    return (url, body, role = 'admin') => fetch(`http://127.0.0.1:${server.address().port}/admin/records${url}`, {
        method: body ? 'POST' : 'GET', redirect: 'manual', headers: { 'x-role': role, 'content-type': 'application/x-www-form-urlencoded' },
        body: body ? new URLSearchParams(body) : undefined
    });
}
const entry = { project_id: '1', community_id: '1', recorded_by: '1', entry_date: '2026-12-03', entry_type: 'visit', people_served: '12' };

test('dashboard forms enforce roles, validate values, and create/edit/delete entries atomically', async t => {
    const db = await setup(t), request = await web(t, db);
    assert.equal((await request('/entries/new', null, '')).status, 401);
    assert.equal((await request('/entries/new', entry, 'field')).status, 403);
    assert.equal((await request('/partners/new', { organization_name: 'Denied' }, 'editor')).status, 403);
    assert.equal((await request('/staff/new')).status, 404);
    const form = await request('/entries/new');
    assert.equal(form.status, 200);
    assert.match(await form.text(), /School/);
    assert.equal((await request('/entries/new', { ...entry, people_served: '-1' })).status, 400);
    assert.equal((await request('/entries/new', { ...entry, community_id: '999' })).status, 400);
    assert.equal((await request('/entries/new', { ...entry, entry_date: '2026-02-30' })).status, 400);
    assert.equal((await request('/entries/new', { ...entry, entry_type: 'story' })).status, 400);
    assert.equal((await request('/entries/new', { ...entry, review_status: 'approved' }, 'editor')).status, 302);
    let row = await db('field_entry').first();
    assert.equal(row.review_status, 'pending');
    await db('field_entry').where({ entry_id: row.entry_id }).update({ review_status: 'approved', reviewed_by: 1, reviewed_at: new Date() });
    assert.equal((await request(`/entries/${row.entry_id}/edit`, { ...entry, people_served: '15' })).status, 302);
    row = await db('field_entry').first();
    assert.equal(row.people_served, 15);
    assert.equal(row.reviewed_by, null);
    assert.equal(row.review_status, 'pending');
    const [photo] = await db('entry_photo').insert({ entry_id: row.entry_id, photo_file_key: 'photo.jpg' });
    await db('photo_consent').insert({ photo_id: photo, person_first_name: 'Person', consent_date: '2026-12-03' });
    await db('story_consent').insert({ entry_id: row.entry_id, person_first_name: 'Person', consent_date: '2026-12-03' });
    const returnTo = '/admin/entries?status=pending&page=2';
    const confirm = await request(`/entries/${row.entry_id}/delete?returnTo=${encodeURIComponent(returnTo)}`);
    assert.equal(confirm.status, 200);
    assert.match(await confirm.text(), /name="returnTo"/);
    assert.ok(await db('field_entry').first());
    const deleted = await request(`/entries/${row.entry_id}/delete`, { returnTo });
    assert.equal(deleted.status, 302);
    assert.equal(deleted.headers.get('location'), returnTo);
    assert.equal((await db('entry_photo')).length, 0);
    assert.equal((await db('photo_consent')).length, 0);
    assert.equal((await db('field_entry')).length, 0);
    assert.equal((await db('audit_log')).length, 3);
    assert.equal((await request(`/entries/${row.entry_id}/delete`, {})).status, 404);
});

test('partners, open conflicts and newsletter drafts have CRUD while history stays immutable', async t => {
    const db = await setup(t), request = await web(t, db);
    for (const people of ['2', '3']) await request('/entries/new', { ...entry, people_served: people });
    assert.equal((await request('/conflicts/new', { left_entry_id: '1', right_entry_id: '1' })).status, 400);
    assert.equal((await request('/conflicts/new', { left_entry_id: '1', right_entry_id: '2' })).status, 302);
    assert.equal((await request('/conflicts/1/edit', { left_entry_id: '2', right_entry_id: '1' })).status, 302);
    assert.equal(JSON.parse((await db('field_conflict').first()).left_json).people_served, 3);
    await db('field_conflict').update({ status: 'resolved' });
    assert.equal((await request('/conflicts/1/delete', {})).status, 409);
    await db('field_conflict').update({ status: 'open' });
    assert.equal((await request('/conflicts/1/delete', {})).status, 302);
    assert.equal((await db('field_entry')).length, 2);
    assert.equal((await request('/partners/new', { organization_name: 'Partner', website: 'javascript:alert(1)' })).status, 400);
    assert.equal((await request('/partners/new', { organization_name: 'Partner' })).status, 302);
    assert.equal((await request('/partners/1/edit', { organization_name: 'Updated' })).status, 302);
    assert.equal((await db('partner_suggestion').first()).organization_name, 'Updated');
    assert.equal((await request('/partners/1/delete', {})).status, 302);
    const draft = { date_start: '2026-12-01', date_end: '2026-12-03', subject: 'News', body: 'Message' };
    assert.equal((await request('/newsletters/new', draft, 'editor')).status, 302);
    assert.equal((await request('/newsletters/1/edit', { ...draft, subject: 'Updated' })).status, 302);
    assert.equal((await db('newsletter').first()).subject, 'Updated');
    await db('newsletter').update({ status: 'sent' });
    assert.equal((await request('/newsletters/1/edit', draft)).status, 409);
    assert.equal((await request('/newsletters/1/delete', {})).status, 409);
    await db('newsletter').update({ status: 'draft' });
    await db('newsletter_delivery').insert({ newsletter_id: 1, email: 'test@example.com', delivery_status: 'sending' });
    assert.equal((await request('/newsletters/1/delete', {})).status, 409);
    await db('newsletter_delivery').del();
    assert.equal((await request('/newsletters/1/delete', {})).status, 302);
    assert.equal((await request('/audit/new', { action_name: 'Fake' })).status, 404);
});

test('inquiry deletion removes owned history, preserves shared records, and rolls back on failure', async t => {
    const db = await setup(t);
    await db('contact').insert({ contact_id: 1, first_name: 'Contact', email: 'person@example.com' });
    await db('organization').insert({ organization_id: 1, organization_name: 'Shared', organization_kind: 'business' });
    await db('crm_status').insert({ crm_status_id: 1, status_name: 'New', sort_order: 1 });
    await db('support_type').insert({ support_type_id: 1, support_name: 'Donation' });
    for (const id of [1, 2]) {
        await db('inquiry').insert({ inquiry_id: id, contact_id: 1, organization_id: 1, inquiry_type: 'donor', message: 'Help', source_page: '/contact', consent_to_contact: true, consent_recorded_at: new Date() });
        await db('prospect').insert({ prospect_id: id, inquiry_id: id, current_status_id: 1 });
    }
    await db('prospect_note').insert({ prospect_id: 1, author_staff_id: 1, note_text: 'Note' });
    await db('prospect_pillar').insert({ prospect_id: 1, pillar_id: 1 });
    await db('prospect_support').insert({ prospect_id: 1, support_type_id: 1 });
    await db('status_change').insert({ prospect_id: 1, to_status_id: 1 });
    await db('inquiry_triage').insert({ prospect_id: 1, predicted_inquiry_type: 'donor', predicted_likely_value: 'high', model_name: 'test' });
    await db('triage_override').insert({ prospect_id: 1, field_name: 'owner' });
    await db('inquiry_submission').insert({ inquiry_submission_id: 1, inquiry_id: 1, submitted_email: 'person@example.com', first_name: 'Person', inquiry_type: 'donor', message: 'Help', source_page: '/contact', consent_to_contact: true, consent_recorded_at: new Date(), submitted_at: new Date() });
    await db('inquiry_submission_pillar').insert({ inquiry_submission_id: 1, pillar_id: 1 });
    await db('inquiry_submission_support').insert({ inquiry_submission_id: 1, support_type_id: 1 });
    await assert.rejects(deleteProspect(db, 1, 999), /FOREIGN KEY/);
    assert.equal((await db('prospect_note')).length, 1);
    assert.equal((await db('inquiry_submission')).length, 1);
    assert.equal(await deleteProspect(db, 1, 1), true);
    for (const table of ['prospect_note', 'prospect_pillar', 'prospect_support', 'status_change', 'inquiry_triage', 'triage_override', 'inquiry_submission', 'inquiry_submission_pillar', 'inquiry_submission_support']) assert.equal((await db(table)).length, 0, table);
    assert.equal((await db('prospect')).length, 1);
    assert.equal((await db('inquiry')).length, 1);
    assert.equal((await db('contact')).length, 1);
    assert.equal((await db('organization')).length, 1);
    assert.equal((await db('audit_log').first()).action_name, 'Deleted inquiry');
    assert.equal(await deleteProspect(db, 1, 1), false);
});
