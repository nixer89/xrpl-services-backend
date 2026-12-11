import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { MAX_USER_AGENT_LENGTH, isDesktopUserAgent } from './userAgent';

//tests of the device detection of the 'User-Agent' header (util/userAgent.ts). Run with 'npm test'

const DESKTOP_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
//the start of the hostile values: a long version number after 'Chrome/' makes some regular expressions of the library very slow
const HOSTILE_PREFIX = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/';

//milliseconds one call takes
function timed(value: unknown): {result: boolean | undefined, ms: number} {
    const start:bigint = process.hrtime.bigint();
    const result:boolean | undefined = isDesktopUserAgent(value);

    return {result: result, ms: Number(process.hrtime.bigint() - start) / 1e6};
}

test('a desktop browser is desktop', () => {
    assert.equal(isDesktopUserAgent(DESKTOP_CHROME), true);
});

test('a smartphone browser is not desktop', () => {
    assert.equal(isDesktopUserAgent(IPHONE_SAFARI), false);
    assert.equal(isDesktopUserAgent(ANDROID_CHROME), false);
});

test('a value which is not a string or is empty is not known', () => {
    for(const value of [undefined, null, '', [DESKTOP_CHROME], 42, {}])
        assert.equal(isDesktopUserAgent(value), undefined, JSON.stringify(value));
});

test('a value longer than the limit is not parsed', () => {
    const { result, ms } = timed(HOSTILE_PREFIX + '9'.repeat(7000));

    assert.equal(result, undefined);
    assert.ok(ms < 50, ms + ' ms');

    //also a normal browser string which is one character too long: it is skipped, not cut
    const tooLong:string = DESKTOP_CHROME + ' ' + 'x'.repeat(MAX_USER_AGENT_LENGTH - DESKTOP_CHROME.length);
    assert.equal(tooLong.length, MAX_USER_AGENT_LENGTH + 1);
    assert.equal(isDesktopUserAgent(tooLong), undefined);
});

test('a hostile value of exactly the limit is parsed in short time', () => {
    //warm up the library first (a normal value which is not in the cache yet)
    isDesktopUserAgent(DESKTOP_CHROME.replace('131.0.0.0', '130.0.0.0'));

    const hostile:string = HOSTILE_PREFIX + '9'.repeat(361);
    assert.equal(hostile.length, MAX_USER_AGENT_LENGTH);

    const { ms } = timed(hostile);
    assert.ok(ms < 500, ms + ' ms');
});

test('a value which was seen before gives the same result', () => {
    for(const value of [DESKTOP_CHROME, IPHONE_SAFARI, ANDROID_CHROME]) {
        const first:boolean | undefined = isDesktopUserAgent(value);

        assert.equal(isDesktopUserAgent(value), first);
    }

    //more different values than the cache keeps: the results stay right
    for(let i = 0; i < 600; i++)
        assert.equal(isDesktopUserAgent(IPHONE_SAFARI.replace('17_6', '17_' + i)), false);

    assert.equal(isDesktopUserAgent(DESKTOP_CHROME), true);
});
