const { test } = require('node:test');
const assert = require('node:assert/strict');
const { eligibleInquiryOwners, selectInquiryOwner } = require('../src/inquiry-assignment');

test('automatic assignment only includes the three named people, ignoring case and whitespace', () => {
    const people = [
        { staff_id: 1, first_name: ' LANDON ', last_name: 'Pack' },
        { staff_id: 2, first_name: 'Landon', last_name: 'McBride' },
        { staff_id: 3, first_name: 'Bradley', last_name: 'Cox' },
        { staff_id: 4, first_name: 'Other', last_name: 'Admin' }
    ];
    assert.deepEqual(eligibleInquiryOwners(people).map(p => p.staff_id), [1, 2, 3]);
});

test('assignment selects the smallest workload with stable ties and no fallback to other staff', () => {
    assert.equal(selectInquiryOwner([
        { staff_id: 1, open_count: 3 },
        { staff_id: 3, open_count: 1 },
        { staff_id: 2, open_count: 1 }
    ]), 2);
    assert.equal(selectInquiryOwner([]), null);
});
