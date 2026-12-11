import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { MAX_REFERER_LENGTH, isRefererOptionTooLong, payloadShapeProblem, refererFromHeader } from './requestInput';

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

const SIGN_IN:any = {options: {expire: 5}, txjson: {TransactionType: 'SignIn'}, custom_meta: {instruction: 'Please sign in', blob: {purpose: 'test'}}};
const PAYMENT:any = {txjson: {TransactionType: 'Payment', Destination: 'rNixerUVPwrhxGDt4UooDu6FJ7zuofvjCF', Amount: '1000000'}, custom_meta: {}};

test('payload: a normal SignIn and a normal Payment are accepted', () => {
    assert.equal(payloadShapeProblem(SIGN_IN), null);
    assert.equal(payloadShapeProblem(PAYMENT), null);
    //options and custom_meta are not needed
    assert.equal(payloadShapeProblem({txjson: {TransactionType: 'TrustSet'}}), null);
});

test('payload: a transaction as txblob is refused, also together with txjson', () => {
    assert.match(payloadShapeProblem({txblob: '1200002280000000'}), /txblob/);
    assert.match(payloadShapeProblem(Object.assign({txblob: '1200002280000000'}, PAYMENT)), /txblob/);
    //whatever its value
    for(const value of [null, '', {}, 0])
        assert.match(payloadShapeProblem(Object.assign({txblob: value}, SIGN_IN)), /txblob/, JSON.stringify(value));
});

test('payload: txjson which is not an object, or without transaction type, is refused', () => {
    for(const txjson of [[{TransactionType: 'Payment'}], '{"TransactionType":"Payment"}', null, 42, undefined])
        assert.match(payloadShapeProblem({txjson: txjson}), /txjson is not an object/, JSON.stringify(txjson));

    for(const type of [undefined, null, '', 42, ['Payment'], {}])
        assert.match(payloadShapeProblem({txjson: {TransactionType: type}}), /TransactionType/, JSON.stringify(type));
});

test('payload: options, custom_meta or custom_meta.blob which is not an object is refused', () => {
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {options: '{"expire":5}'})), /options/);
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {options: [5]})), /options/);
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {options: null})), /options/);
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {custom_meta: 'text\nwith a line break'})), /custom_meta/);
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {custom_meta: {blob: 'text'}})), /custom_meta.blob/);
    assert.match(payloadShapeProblem(Object.assign({}, SIGN_IN, {custom_meta: {blob: ['a']}})), /custom_meta.blob/);
});

test('payload: something else than an object is refused', () => {
    for(const value of [null, undefined, 'text', 42, [SIGN_IN]])
        assert.notEqual(payloadShapeProblem(value), null, JSON.stringify(value));
});
