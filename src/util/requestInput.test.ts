import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { MAX_REFERER_LENGTH, isRefererOptionTooLong, refererFromHeader } from './requestInput';

//tests of the checks of values a caller sends with a sign request (util/requestInput.ts). Run with 'npm test'

test('referer option: longer than the limit is refused', () => {
    assert.equal(isRefererOptionTooLong({referer: 'https://xrpl.services/tools'}), false);
    assert.equal(isRefererOptionTooLong({referer: 'x'.repeat(MAX_REFERER_LENGTH)}), false);
    assert.equal(isRefererOptionTooLong({referer: 'x'.repeat(MAX_REFERER_LENGTH + 1)}), true);
    assert.equal(isRefererOptionTooLong({referer: 'x'.repeat(50000)}), true);
    //no referer, no options: nothing to refuse (a referer which is not a string is refused by the type check of the route)
    assert.equal(isRefererOptionTooLong({}), false);
    assert.equal(isRefererOptionTooLong(null), false);
    assert.equal(isRefererOptionTooLong(undefined), false);
});

test('referer header: without query string, too long is treated as not sent', () => {
    assert.equal(refererFromHeader('https://xrpl.services/tools'), 'https://xrpl.services/tools');
    assert.equal(refererFromHeader('https://xrpl.services/tools?account=rXYZ&x=1'), 'https://xrpl.services/tools');
    //the limit counts without the query string
    assert.equal(refererFromHeader('https://a.example/' + 'x'.repeat(200) + '?' + 'q'.repeat(5000)), 'https://a.example/' + 'x'.repeat(200));
    assert.equal(refererFromHeader('x'.repeat(MAX_REFERER_LENGTH)), 'x'.repeat(MAX_REFERER_LENGTH));
    assert.equal(refererFromHeader('x'.repeat(MAX_REFERER_LENGTH + 1)), undefined);
    assert.equal(refererFromHeader('https://a.example/' + 'x'.repeat(50000)), undefined);
    for(const value of [undefined, null, '', '?only=query', ['https://a.example'], 42])
        assert.equal(refererFromHeader(value), undefined, JSON.stringify(value));
});
