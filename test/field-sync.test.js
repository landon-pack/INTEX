const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/js/field.js'), 'utf8');
function functionSource(name, end) {
    return source.slice(source.indexOf('    function ' + name + '('), source.indexOf(end, source.indexOf('    function ' + name + '(')));
}
function harness(rows, upload) {
    const events = [];
    const context = vm.createContext({
        navigator: { onLine: true }, document: { getElementById: () => ({}) },
        syncing: false, syncPromise: Promise.resolve(),
        allEntries: async () => structuredClone(rows),
        putEntry: async row => { rows[rows.findIndex(r => r.client_id === row.client_id)] = structuredClone(row); },
        drawSaves: () => events.push('draw'), updateConnectionUi() {}, setSyncStatus() {},
        refreshFromOffice: async () => events.push('review'),
        fetchWithTimeout: async (url, options) => {
            events.push('post');
            return { ok: true, json: async () => ({ results: JSON.parse(options.body).entries.map(row => ({ client_id: row.client_id, status: 'saved' })) }) };
        },
        entryForSync: row => row, resultList: data => data.results,
        resultFor: (results, id) => results.find(row => row.client_id === id),
        sendPhotos: upload || (async () => {}), photoSyncError: () => 'Photo upload failed.'
    });
    vm.runInContext(functionSource('needsSync', '    // Handles photo sync error.')
        + functionSource('sendPending', '    // Check for review changes')
        + functionSource('statusWords', '    // Handles place line.'), context);
    return { context, events };
}

test('a new visit uploads before unrelated review checks and persists acknowledgment before photos finish', async () => {
    const rows = [{ client_id: 'new', send_status: 'saved', photos: [{ uploaded: false }] },
        { client_id: 'old', send_status: 'sent', visit_synced: true }];
    let release, started;
    const uploading = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const { context, events } = harness(rows, async () => { started(); await gate; });
    const sending = context.sendPending(false);
    await uploading;
    assert.equal(events[0], 'post');
    assert.equal(rows[0].visit_synced, true);
    assert.equal(rows[0].review_status, 'pending');
    assert.match(context.statusWords(rows[0]), /Visit synced to office.*Photos/);
    assert.ok(events.includes('draw'));
    release();
    await sending;
    assert.equal(rows[0].send_status, 'sent');
    assert.match(context.statusWords(rows[0]), /Waiting for review/);
});

test('photo failure retains the server acknowledgment and remains retryable', async () => {
    const rows = [{ client_id: 'visit', send_status: 'saved', photos: [{}] }];
    const { context } = harness(rows, async () => { throw new Error('photo'); });
    await context.sendPending(false);
    assert.equal(rows[0].visit_synced, true);
    assert.equal(rows[0].send_status, 'failed');
    assert.equal(context.needsSync(rows[0]), true);
    assert.match(context.statusWords(rows[0]), /Visit synced to office.*Photo upload failed/);
});

test('a sync request arriving during an upload drains newly queued work afterward', async () => {
    const rows = [{ client_id: 'first', send_status: 'saved', photos: [] }];
    let release, started;
    const uploading = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const { context, events } = harness(rows, async () => { started(); await gate; });
    const first = context.sendPending(false);
    await uploading;
    rows.push({ client_id: 'second', send_status: 'saved', photos: [] });
    const second = context.sendPending(false);
    release();
    await Promise.all([first, second]);
    assert.equal(rows[1].send_status, 'sent');
    assert.equal(events.filter(e => e === 'post').length, 2);
});

test('offline visits stay local and server existence does not falsely acknowledge local edits', async () => {
    const rows = [{ client_id: 'visit', send_status: 'saved', server_received: true }];
    const { context, events } = harness(rows);
    context.navigator.onLine = false;
    await context.sendPending(false);
    assert.deepEqual(events, []);
    assert.equal(context.needsSync(rows[0]), true);
    assert.match(context.statusWords(rows[0]), /Local changes are waiting/);
});
