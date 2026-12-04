// Reuse the same staff form for several kinds of records. Each kind has its own fields and permissions.
const express = require('express');
const crypto = require('node:crypto');

// Defines the label, type, and validation settings for one form field.
const field = (name, label, type = 'text', required = false, extra = {}) => ({ name, label, type, required, ...extra });
const definitions = {
    entries: {
        table: 'field_entry', key: 'entry_id', title: 'entry', recordType: 'entry', roles: ['admin', 'editor'],
        warning: 'This deletes the entry, its photo and consent records, and related conflicts. Existing page content is kept. This cannot be undone.',
        fields: [
            field('project_id', 'Project', 'select', true, { lookup: ['project', 'project_id', 'project_name'] }),
            field('community_id', 'Place', 'select', false, { lookup: ['community', 'community_id', 'community_name'] }),
            field('recorded_by', 'Recorded by', 'select', true, { lookup: ['staff', 'staff_id', 'email'] }),
            field('entry_date', 'Visit date', 'date', true),
            field('entry_type', 'Entry type', 'select', true, { values: ['visit', 'people_served', 'business_metrics', 'story'] }),
            field('people_served', 'People helped', 'number', false, { integer: true, min: 0 }),
            field('employees', 'Employees', 'number', false, { integer: true, min: 0 }),
            field('hours_worked', 'Hours worked', 'number', false, { min: 0 }),
            field('monthly_revenue', 'Revenue', 'number', false, { min: 0 }),
            field('currency', 'Currency (three letters)', 'text', false, { max: 3 }),
            field('note', 'Note', 'textarea'), field('story_text', 'Story', 'textarea')
        ]
    },
    conflicts: {
        table: 'field_conflict', key: 'conflict_id', title: 'conflict', recordType: 'conflict', roles: ['admin', 'editor'],
        warning: 'This deletes the conflict record. Both field entries are kept. This cannot be undone.',
        fields: [
            field('left_entry_id', 'First entry', 'select', true, { lookup: ['field_entry', 'entry_id', 'entry_date'] }),
            field('right_entry_id', 'Second entry', 'select', true, { lookup: ['field_entry', 'entry_id', 'entry_date'] })
        ]
    },
    partners: {
        table: 'partner_suggestion', key: 'suggestion_id', title: 'potential partner', recordType: 'partner', roles: ['admin'],
        warning: 'This removes this saved potential partner. This cannot be undone.',
        fields: [field('organization_name', 'Organization', 'text', true), field('website', 'Website', 'url'),
            field('location', 'Location'), field('mission_summary', 'Mission', 'textarea'),
            field('alignment_reason', 'Why they fit', 'textarea'), field('partnership_idea', 'Partnership idea', 'textarea'),
            field('contact_hint', 'Public contact'), field('search_focus', 'Focus')]
    },
    newsletters: {
        table: 'newsletter', key: 'newsletter_id', title: 'newsletter draft', recordType: 'newsletter', roles: ['admin', 'editor'],
        warning: 'This deletes the unsent newsletter draft. This cannot be undone.',
        fields: [field('date_start', 'From', 'date', true), field('date_end', 'Through', 'date', true),
            field('subject', 'Subject', 'text', true, { max: 200 }), field('body', 'Message', 'textarea', true, { max: 12000 })]
    }
};
// Stops the request with a clear status code and message when validation fails.
function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
function entriesReturnTo(value) {
    const fallback = '/admin/entries';
    if (typeof value !== 'string' || value.length > 500) return fallback;
    try {
        const target = new URL(value, 'https://intex.invalid');
        if (target.origin !== 'https://intex.invalid' || target.pathname !== fallback) return fallback;
        const params = new URLSearchParams();
        const status = target.searchParams.get('status');
        if (['pending', 'approved', 'rejected'].includes(status)) params.set('status', status);
        const page = target.searchParams.get('page');
        if (page && /^\d{1,5}$/.test(page)) params.set('page', page);
        const query = params.toString();
        return fallback + (query ? `?${query}` : '');
    } catch (_) {
        return fallback;
    }
}

// Handles form fields.
async function formFields(db, def) {
    return Promise.all(def.fields.map(async f => {
        let options = (f.values || []).map(value => ({ value, label: value.replaceAll('_', ' ') }));
        if (f.lookup) {
            const [table, key, label] = f.lookup;
            options = (await db(table).select(key, label).orderBy(key)).map(row => ({ value: row[key], label: `${row[key]} — ${row[label] instanceof Date ? row[label].toISOString().slice(0, 10) : row[label]}` }));
        }
        return { ...f, options };
    }));
}
// Read only the configured form fields and validate their types and lookup values.
async function valuesFor(db, def, body) {
    const values = {};
    for (const f of def.fields) {
        const raw = body[f.name];
        if (raw != null && typeof raw !== 'string') fail(`${f.label} must be a single value.`);
        const value = (raw || '').trim();
        if (!value) { if (f.required) fail(`${f.label} is required.`); values[f.name] = null; continue; }
        if (value.length > (f.max || (f.type === 'textarea' ? 12000 : 255))) fail(`${f.label} is too long.`);
        if (f.type === 'number') {
            const number = Number(value);
            if (!Number.isFinite(number) || (f.integer && !Number.isSafeInteger(number)) || number < f.min) fail(`${f.label} must be a valid nonnegative number.`);
            values[f.name] = number;
        } else if (f.lookup) {
            const [table, key] = f.lookup;
            if (!/^\d+$/.test(value) || !(await db(table).where({ [key]: value }).first())) fail(`Choose a valid ${f.label.toLowerCase()}.`);
            values[f.name] = Number(value);
        } else {
            if (f.values && !f.values.includes(value)) fail(`Choose a valid ${f.label.toLowerCase()}.`);
            if (f.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) fail(`${f.label} must be a valid date.`);
            if (f.type === 'url' && !/^https?:\/\//i.test(value)) fail('Website must start with http:// or https://.');
            values[f.name] = value;
        }
    }
    return values;
}
// Protect completed conflict decisions and newsletter deliveries from later edits.
async function assertMutable(db, kind, row) {
    if (!row) return;
    if (kind === 'conflicts' && row.status !== 'open') fail('Resolved conflicts are read-only history.', 409);
    if (kind === 'newsletters') {
        if (!['draft', 'error'].includes(row.status) || await db('newsletter_delivery').where({ newsletter_id: row.newsletter_id }).first()) {
            fail('Newsletters that are generating, sending, or sent are read-only.', 409);
        }
    }
}

// Save the crops with the report edit. Check that each photo belongs to this report.
async function savePhotoCrops(db, entryId, crops) {
    if (!crops) return;
    for (const [key, crop] of Object.entries(crops)) {
        if (!/^photo_[1-9]\d*$/.test(key) || !crop) fail('Invalid photo.');
        const photoId = key.slice('photo_'.length);
        const values = {};
        for (const [name, min, max] of [['crop_x', 0, 100], ['crop_y', 0, 100], ['crop_zoom', 100, 300]]) {
            const raw = crop[name];
            if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw) || Number(raw) < min || Number(raw) > max) {
                fail('Choose a valid photo crop.');
            }
            values[name] = Number(raw);
        }
        const updated = await db('entry_photo').where({ entry_id: entryId, photo_id: photoId }).update(values);
        if (!updated) fail('This photo is no longer attached to the entry.');
    }
}
// Prepares.
async function prepare(db, kind, values, previous, staffId) {
    if (kind === 'entries') {
        if (values.community_id && !(await db('project_community').where({ project_id: values.project_id, community_id: values.community_id }).first())) fail('Choose a place assigned to this project.');
        if (values.entry_type === 'story' && !values.story_text) fail('Story text is required for a story entry.');
        if (values.currency) values.currency = values.currency.toUpperCase();
        if (values.currency && !/^[A-Z]{3}$/.test(values.currency)) fail('Currency must contain three letters.');
        if (values.monthly_revenue != null && !values.currency) fail('Currency is required when revenue is entered.');
        // Changed figures need review again before appearing in public reports.
        Object.assign(values, { review_status: 'pending', reviewed_at: null, reviewed_by: null });
        if (!previous) values.client_id = crypto.randomUUID();
    }
    if (kind === 'conflicts') {
        if (values.left_entry_id === values.right_entry_id) fail('Choose two different entries.');
        const left = await db('field_entry').where({ entry_id: values.left_entry_id }).first();
        const right = await db('field_entry').where({ entry_id: values.right_entry_id }).first();
        Object.assign(values, { left_json: JSON.stringify(left), right_json: JSON.stringify(right), project_id: left.project_id, community_id: left.community_id, entry_date: left.entry_date, status: 'open' });
    }
    if (kind === 'partners' && !previous) values.generated_by = staffId;
    if (kind === 'newsletters') {
        if (values.date_start > values.date_end) fail('The end date must be on or after the start date.');
        if (!previous) Object.assign(values, { status: 'draft', generated_by: staffId, generated_at: new Date() });
        else Object.assign(values, { status: 'draft', error_message: null });
    }
}
// Removes.
async function remove(db, kind, def, id) {
    if (kind === 'entries') {
        const photos = db('entry_photo').where({ entry_id: id }).select('photo_id');
        await db('photo_consent').whereIn('photo_id', photos).del();
        await db('entry_photo').where({ entry_id: id }).del();
        await db('story_consent').where({ entry_id: id }).del();
        await db('field_conflict').where('left_entry_id', id).orWhere('right_entry_id', id).orWhere('resolved_entry_id', id).del();
        await db('block').where({ source_entry_id: id }).update({ source_entry_id: null });
    }
    await db(def.table).where({ [def.key]: id }).del();
}
// These addresses start with /admin/records. The kind names the category, such as
// entries. The ID selects one record. Both are checked before a form opens.
function router(getDb, requireStaff) {
    const routes = express.Router();
    routes.use(requireStaff);
    routes.param('kind', (req, res, next, kind) => {
        const def = Object.hasOwn(definitions, kind) && definitions[kind];
        if (!def) return res.status(404).send('Table not found.');
        if (!def.roles.includes(req.staff.role)) return res.status(403).send('Not allowed.');
        req.definition = def;
        next();
    });
    routes.param('id', (req, res, next, id) => {
        if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return res.status(404).send('Record not found.');
        next();
    });
    // Renders the record form with the current values and any validation message.
    const render = async (req, res, error = '', status = 200) => {
        const def = req.definition, db = getDb(), kind = req.params.kind;
        const row = req.params.id ? await db(def.table).where({ [def.key]: req.params.id }).first() : null;
        if (req.params.id && !row) return res.status(404).send('Record not found.');
        await assertMutable(db, kind, row);
        const values = error ? req.body : { ...(row || {}) };
        for (const f of def.fields) if (values[f.name] instanceof Date) values[f.name] = values[f.name].toISOString().slice(0, 10);
        const deleting = req.path.endsWith('/delete');
        const photos = kind === 'entries' && row && !deleting
            ? await db('entry_photo').where({ entry_id: row.entry_id }).orderBy('photo_order')
            : [];
        const photoUploadErrors = {
            large: 'The photo must be 5 MB or smaller.',
            invalid: 'Choose a JPEG photo.',
            missing: 'Choose a photo to upload.',
            people: 'Choose whether people are shown in the photo.',
            upload: 'The photo could not be saved. Check the server storage and try again.'
        };
        res.status(status).render('admin-record-form', { staff: req.staff, def, kind, row, values, photos, fields: await formFields(db, def), error, deleting, returnTo: kind === 'entries' ? entriesReturnTo(req.query.returnTo) : `/admin/${kind}`, photoAdded: req.query.photoAdded === '1', photoUploadError: photoUploadErrors[req.query.photoError] || '', photoDeleted: req.query.photoDeleted === '1', photoDeleteWarning: req.query.photoDeleteWarning === '1', photoDeleteError: req.query.photoDeleteError === '1' });
    };
    // GET opens a blank form, a filled edit form, or a delete confirmation.
    routes.get('/:kind/new', (req, res) => render(req, res));
    routes.get('/:kind/:id/edit', (req, res) => render(req, res));
    routes.get('/:kind/:id/delete', (req, res) => render(req, res));
    // Save the record change and activity log together so neither is left half finished.
    const mutate = async (req, res) => {
        const db = getDb(), def = req.definition, kind = req.params.kind, id = req.params.id;
        const deleting = req.path.endsWith('/delete');
        try {
            await db.transaction(async trx => {
                let query = id ? trx(def.table).where({ [def.key]: id }) : null;
                if (query && trx.client.config.client === 'pg') query = query.forUpdate();
                const previous = query ? await query.first() : null;
                if (id && !previous) fail('Record not found.', 404);
                await assertMutable(trx, kind, previous);
                let recordId = id;
                if (deleting) await remove(trx, kind, def, id);
                else {
                    const values = await valuesFor(trx, def, req.body);
                    await prepare(trx, kind, values, previous, req.staff.staff_id);
                    if (id && kind === 'entries') await savePhotoCrops(trx, id, req.body.crops);
                    if (id) await trx(def.table).where({ [def.key]: id }).update(values);
                    else { const [created] = await trx(def.table).insert(values).returning(def.key); recordId = typeof created === 'object' ? created[def.key] : created; }
                }
                await trx('audit_log').insert({ staff_id: req.staff.staff_id, action_name: `${deleting ? 'Deleted' : id ? 'Updated' : 'Created'} ${def.title}`, record_type: def.recordType, record_id: recordId });
            });
            res.redirect(kind === 'entries' && deleting ? entriesReturnTo(req.body.returnTo || req.query.returnTo) : `/admin/${kind}`);
        } catch (error) {
            if (error.status === 400) return render(req, res, error.message, 400);
            if (error.status) return res.status(error.status).send(error.message);
            console.error('Dashboard record change failed:', error);
            return render(req, res, 'The record could not be saved. Check the values and try again.', 503);
        }
    };
    // POST applies the submitted change and takes staff back to the record list.
    routes.post('/:kind/new', mutate);
    routes.post('/:kind/:id/edit', mutate);
    routes.post('/:kind/:id/delete', mutate);
    return routes;
}
module.exports = { router };
