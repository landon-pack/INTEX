const { test } = require('node:test');
const assert = require('node:assert/strict');
const { draftInquiryEmail, draftErrorCode } = require('../src/inquiry-draft');

const success = () => ({ ok: true, status: 200, json: async () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ subject: 'Hello', body: 'Thanks for contacting us.' }) }] } }]
}) });

for (const failure of [429, 500, 502, 503, 504, 'network', 'timeout']) {
    test(`email drafting recovers from temporary ${failure} failure`, async () => {
        let calls = 0;
        const draft = await draftInquiryEmail({
            apiKey: 'test-key', retryWaitMs: 0,
            fetchImpl: async () => {
                if (++calls > 1) return success();
                if (failure === 'network') throw new TypeError('fetch failed');
                if (failure === 'timeout') throw new DOMException('Timed out', 'AbortError');
                return { ok: false, status: failure };
            }
        });
        assert.equal(calls, 2);
        assert.equal(draft.subject, 'Hello');
    });
}

test('persistent service failures stop after one retry and explain the failure', async () => {
    let calls = 0;
    await assert.rejects(draftInquiryEmail({
        apiKey: 'test-key', retryWaitMs: 0,
        fetchImpl: async () => { calls++; return { ok: false, status: 503, text: async () => 'Unavailable' }; }
    }), err => draftErrorCode(err) === 'draft_unavailable');
    assert.equal(calls, 2);
});

test('access failures are not retried and error categories are actionable', async () => {
    let calls = 0;
    await assert.rejects(draftInquiryEmail({
        apiKey: 'test-key', retryWaitMs: 0,
        fetchImpl: async () => { calls++; return { ok: false, status: 403, text: async () => 'Denied' }; }
    }), err => draftErrorCode(err) === 'draft_access');
    assert.equal(calls, 1);
    assert.equal(draftErrorCode({ status: 429 }), 'draft_rate_limit');
    assert.equal(draftErrorCode({ code: 'draft_timeout' }), 'draft_timeout');
    assert.equal(draftErrorCode({ code: 'empty_draft' }), 'draft_empty');
});
