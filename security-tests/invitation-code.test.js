import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInvitationCode } from '../admin-panel/src/invitation-code.js';

test('generated invitation codes contain one uppercase letter followed by six digits', () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        assert.match(createInvitationCode(), /^[A-Z][0-9]{6}$/);
    }
});
