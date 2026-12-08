import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { AccessDeps, AccessRequest, EnforcementMode, SessionRecord, SessionStore, bearerSessionId, checkAccess, checkInstruction, checkPayloadPermissions, createSessionId, evaluateSession,
         evaluateTurnstileAnswer, hostsOfApplication, isOttConfirmed, isSessionId, isTurnstileToken, newSessionRecord, ottAccount, parseEnforcementMode, passesRefusalThreshold, refusalLogLine,
         sessionFromFields, sessionKey, sessionToFields, stripCallerUserToken, turnstileSecretProblem } from './session';

//tests of the session rules (util/session.ts). Run with 'npm test'. No database, no redis and no network: the store is a map in memory

const APP_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const APP_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const ORIGIN_A = 'https://app-a.example';
const ORIGIN_B = 'https://app-b.example';
const ACCOUNT = 'rNixerUVPwrhxGDt4UooDu6FJ7zuofvjCF';
const TTL = 1800;

//the entries of the AllowedOrigins collection
const ORIGINS:any[] = [
    {origin: ORIGIN_A + ',https://www.app-a.example,http://localhost:4200', applicationId: APP_A, allowRawTrx: true, allowedTransactionTypes: ['SignIn', 'Payment']},
    {origin: ORIGIN_B, applicationId: APP_B}
];

interface TestStore extends SessionStore {
    sessions: Map<string, {record: SessionRecord, count: number}>,
    calls: {load: number, count: number},
    fail: boolean
}

function memoryStore(): TestStore {
    const store:TestStore = {
        sessions: new Map(),
        calls: {load: 0, count: 0},
        fail: false,
        load: async (sessionId: string) => {
            store.calls.load++;

            if(store.fail)
                throw new Error("redis is not available");

            return store.sessions.has(sessionId) ? store.sessions.get(sessionId).record : null;
        },
        countSignRequest: async (sessionId: string) => {
            store.calls.count++;

            if(store.fail)
                throw new Error("redis is not available");

            if(!store.sessions.has(sessionId))
                return -1;

            return ++store.sessions.get(sessionId).count;
        }
    };

    return store;
}

function setup(mode: EnforcementMode, now: number = 1000000) {
    const store:TestStore = memoryStore();
    const clock = {now: now};

    const deps:AccessDeps = {
        mode: mode,
        limits: {ttlSeconds: TTL, maxPayloadsWeb: 20, maxPayloadsXapp: 100},
        store: store,
        getApplicationId: async (origin: string) => {
            const entry = ORIGINS.find(properties => properties.origin.split(',').includes(origin));
            return entry ? entry.applicationId : null;
        },
        getOriginProperties: async (applicationId: string) => ORIGINS.find(properties => properties.applicationId === applicationId),
        now: () => clock.now
    };

    //issues a session like the routes do
    const issue = (applicationId: string, kind: 'web' | 'xapp' = 'web'): string => {
        const sessionId:string = createSessionId();
        store.sessions.set(sessionId, {record: newSessionRecord(applicationId, kind, clock.now, TTL), count: 0});
        return sessionId;
    };

    return {store, clock, deps, issue};
}

function signRequest(origin: string, sessionId?: string, payload?: any, options?: any): AccessRequest {
    return {
        origin: origin,
        authorization: sessionId ? 'Bearer ' + sessionId : undefined,
        signRequest: {payload: payload || {txjson: {TransactionType: 'SignIn'}}, options: options}
    };
}

test('a valid Origin without session is refused', async () => {
    const {deps, store} = setup('enforce');

    const result = await checkAccess(deps, signRequest(ORIGIN_A));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.status, 401);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');
    assert.equal(store.calls.count, 0);
});

test('something else than a session in the Authorization header is refused', async () => {
    const {deps, store} = setup('enforce');

    for(const authorization of ['Bearer abc', 'Basic ' + createSessionId(), createSessionId(), 'Bearer ' + createSessionId() + 'x', 'Bearer ' + createSessionId()]) {
        const result = await checkAccess(deps, {origin: ORIGIN_A, authorization: authorization, signRequest: {payload: {txjson: {TransactionType: 'SignIn'}}, options: null}});

        assert.equal(result.allowed, false, authorization.substring(0, 10));
        assert.equal(result.finding.code, 'SESSION_REQUIRED');
    }

    assert.equal(store.calls.count, 0);
});

test('a session of the application is accepted and counted', async () => {
    const {deps, store, issue} = setup('enforce');
    const sessionId:string = issue(APP_A);

    const result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, true);
    assert.equal(result.finding, undefined);
    assert.equal(result.applicationId, APP_A);
    assert.equal(result.session.kind, 'web');
    assert.equal(store.sessions.get(sessionId).count, 1);

    //every origin of the application can use the session
    assert.equal((await checkAccess(deps, signRequest('http://localhost:4200', sessionId))).allowed, true);
});

test('a session of application A with the Origin of application B is refused', async () => {
    const {deps, store, issue} = setup('enforce');
    const sessionId:string = issue(APP_A);

    const result = await checkAccess(deps, signRequest(ORIGIN_B, sessionId));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.status, 401);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');
    assert.match(result.finding.reason, /another application/);
    assert.equal(store.sessions.get(sessionId).count, 0);
});

test('an Origin which belongs to no application is refused', async () => {
    const {deps, issue} = setup('enforce');

    for(const origin of ['https://unknown.example', '', undefined, null, 42]) {
        const result = await checkAccess(deps, {origin: origin, authorization: 'Bearer ' + issue(APP_A), signRequest: {payload: {txjson: {TransactionType: 'SignIn'}}, options: null}});

        assert.equal(result.allowed, false);
        assert.equal(result.finding.status, 403);
        assert.equal(result.finding.code, 'ORIGIN_NOT_ALLOWED');
    }
});

test('an expired session is refused', async () => {
    const {deps, clock, store, issue} = setup('enforce');
    const sessionId:string = issue(APP_A);

    clock.now += TTL * 1000 - 1;
    assert.equal((await checkAccess(deps, signRequest(ORIGIN_A, sessionId))).allowed, true);

    //the stored session is past its lifetime (redis has not removed it yet)
    clock.now += 1;
    let result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');
    assert.match(result.finding.reason, /expired/);
    assert.equal(store.sessions.get(sessionId).count, 1);

    //redis has removed it
    store.sessions.delete(sessionId);
    result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');

    assert.notEqual(evaluateSession(null, APP_A, 0), null);
    assert.equal(evaluateSession(newSessionRecord(APP_A, 'web', 0, TTL), APP_A, TTL * 1000 - 1), null);
    assert.notEqual(evaluateSession(newSessionRecord(APP_A, 'web', 0, TTL), APP_A, TTL * 1000), null);
});

test('a session which disappears before the sign request is counted is refused', async () => {
    const {deps, store, issue} = setup('enforce');
    const sessionId:string = issue(APP_A);

    store.countSignRequest = async () => -1;

    const result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');
});

test('the request after the limit is refused with SESSION_LIMIT', async () => {
    const {deps, issue} = setup('enforce');
    const web:string = issue(APP_A, 'web');
    const xapp:string = issue(APP_A, 'xapp');

    for(let i = 0; i < 20; i++)
        assert.equal((await checkAccess(deps, signRequest(ORIGIN_A, web))).allowed, true, "web request " + (i + 1));

    let result = await checkAccess(deps, signRequest(ORIGIN_A, web));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.status, 401);
    assert.equal(result.finding.code, 'SESSION_LIMIT');

    //the session of an xApp has an own (higher) limit
    for(let i = 0; i < 100; i++)
        assert.equal((await checkAccess(deps, signRequest(ORIGIN_A, xapp))).allowed, true, "xapp request " + (i + 1));

    result = await checkAccess(deps, signRequest(ORIGIN_A, xapp));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.code, 'SESSION_LIMIT');
});

test('a request which only needs a session is not counted', async () => {
    const {deps, store, issue} = setup('enforce');
    const sessionId:string = issue(APP_A);

    for(let i = 0; i < 30; i++)
        assert.equal((await checkAccess(deps, {origin: ORIGIN_A, authorization: 'Bearer ' + sessionId})).allowed, true);

    assert.equal(store.sessions.get(sessionId).count, 0);
    assert.equal((await checkAccess(deps, {origin: ORIGIN_A, authorization: undefined})).finding.code, 'SESSION_REQUIRED');
});

test('a caller supplied user_token is removed', () => {
    const payload:any = {user_token: 'c5bc4ccc-28fa-4080-b702-0d3aac97b993', txjson: {TransactionType: 'SignIn'}, custom_meta: {identifier: 'x'}};

    assert.equal(stripCallerUserToken(payload), true);
    assert.equal('user_token' in payload, false);
    assert.deepEqual(payload, {txjson: {TransactionType: 'SignIn'}, custom_meta: {identifier: 'x'}});

    //also a value which is not a string, and nothing happens without one
    const other:any = {user_token: null, txjson: {}};
    assert.equal(stripCallerUserToken(other), true);
    assert.equal('user_token' in other, false);
    assert.equal(stripCallerUserToken({txjson: {}}), false);
    assert.equal(stripCallerUserToken(null), false);
    assert.equal(stripCallerUserToken('text'), false);
});

test('an option the application does not have is refused in enforce and served in log', async () => {
    //application A has allowRawTrx, but not allowIssuing. Application B has neither
    for(const [origin, appId, options] of [[ORIGIN_A, APP_A, {issuing: true}], [ORIGIN_B, APP_B, {isRawTrx: true}], [ORIGIN_B, APP_B, {issuing: true}]] as [string, string, any][]) {
        const enforce = setup('enforce');
        const enforceSession:string = enforce.issue(appId);
        let result = await checkAccess(enforce.deps, signRequest(origin, enforceSession, {txjson: {TransactionType: 'Payment'}}, options));

        assert.equal(result.allowed, false, JSON.stringify(options));
        assert.equal(result.finding.status, 403);
        assert.equal(result.finding.code, 'OPTION_NOT_ALLOWED');
        //a refused request does not use up the session
        assert.equal(enforce.store.sessions.get(enforceSession).count, 0);

        const log = setup('log');
        result = await checkAccess(log.deps, signRequest(origin, log.issue(appId), {txjson: {TransactionType: 'Payment'}}, options));

        assert.equal(result.allowed, true, JSON.stringify(options));
        assert.equal(result.finding.code, 'OPTION_NOT_ALLOWED');
    }

    //the option the application has is accepted, and an option which is switched off is not a request for it
    const {deps, issue} = setup('enforce');
    assert.equal((await checkAccess(deps, signRequest(ORIGIN_A, issue(APP_A), {txjson: {TransactionType: 'Payment'}}, {isRawTrx: true}))).allowed, true);
    assert.equal((await checkAccess(deps, signRequest(ORIGIN_B, issue(APP_B), {txjson: {TransactionType: 'Payment'}}, {isRawTrx: false, issuing: false, web: true}))).allowed, true);
});

test('a transaction type the application does not have is refused in enforce and served in log', async () => {
    const enforce = setup('enforce');
    let result = await checkAccess(enforce.deps, signRequest(ORIGIN_A, enforce.issue(APP_A), {txjson: {TransactionType: 'AccountDelete'}}));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.status, 403);
    assert.equal(result.finding.code, 'TRANSACTION_TYPE_NOT_ALLOWED');

    const log = setup('log');
    result = await checkAccess(log.deps, signRequest(ORIGIN_A, log.issue(APP_A), {txjson: {TransactionType: 'AccountDelete'}}));

    assert.equal(result.allowed, true);
    assert.equal(result.finding.code, 'TRANSACTION_TYPE_NOT_ALLOWED');

    //upper / lower case is ignored, a payload without type is not in the list
    assert.equal((await checkAccess(enforce.deps, signRequest(ORIGIN_A, enforce.issue(APP_A), {txjson: {TransactionType: ' payment '}}))).allowed, true);
    assert.equal((await checkAccess(enforce.deps, signRequest(ORIGIN_A, enforce.issue(APP_A), {txjson: {}}))).allowed, false);
    assert.equal((await checkAccess(enforce.deps, signRequest(ORIGIN_A, enforce.issue(APP_A), {txblob: '1200'}))).allowed, false);

    //an application without list can use all types
    assert.equal((await checkAccess(enforce.deps, signRequest(ORIGIN_B, enforce.issue(APP_B), {txjson: {TransactionType: 'AccountDelete'}}))).allowed, true);
});

test('permissions: missing fields mean false / all types', () => {
    const payment:any = {txjson: {TransactionType: 'Payment'}};

    assert.equal(checkPayloadPermissions(payment, null, null), null);
    assert.equal(checkPayloadPermissions(payment, {}, {}), null);
    assert.equal(checkPayloadPermissions(payment, {isRawTrx: true}, {allowRawTrx: true}), null);
    assert.equal(checkPayloadPermissions(payment, {issuing: true}, {allowIssuing: true}), null);
    assert.equal(checkPayloadPermissions(payment, {isRawTrx: true}, undefined).code, 'OPTION_NOT_ALLOWED');
    assert.equal(checkPayloadPermissions(payment, {isRawTrx: true}, {allowIssuing: true}).code, 'OPTION_NOT_ALLOWED');
    assert.equal(checkPayloadPermissions(payment, {issuing: true}, {allowRawTrx: true}).code, 'OPTION_NOT_ALLOWED');
    //only the boolean true allows something
    assert.equal(checkPayloadPermissions(payment, {isRawTrx: true}, {allowRawTrx: 'true'}).code, 'OPTION_NOT_ALLOWED');
    assert.equal(checkPayloadPermissions(payment, {issuing: 1}, {allowIssuing: 1}).code, 'OPTION_NOT_ALLOWED');
    //a list which is empty or not a list allows no type
    assert.equal(checkPayloadPermissions(payment, null, {allowedTransactionTypes: []}).code, 'TRANSACTION_TYPE_NOT_ALLOWED');
    assert.equal(checkPayloadPermissions(payment, null, {allowedTransactionTypes: 'Payment'}).code, 'TRANSACTION_TYPE_NOT_ALLOWED');
    assert.equal(checkPayloadPermissions(payment, null, {allowedTransactionTypes: ['PAYMENT']}), null);
});

test('mode off: nothing is checked and redis is not asked', async () => {
    const {deps, store} = setup('off');

    for(const request of [signRequest(ORIGIN_A), signRequest('https://unknown.example'), signRequest(ORIGIN_B, createSessionId(), {txjson: {TransactionType: 'Payment'}}, {isRawTrx: true, issuing: true})]) {
        const result = await checkAccess(deps, request);

        assert.equal(result.allowed, true);
        assert.equal(result.finding, undefined);
    }

    assert.deepEqual(store.calls, {load: 0, count: 0});
});

test('mode log: a request without session is served and reported', async () => {
    const {deps, issue, store} = setup('log');

    let result = await checkAccess(deps, signRequest(ORIGIN_A));

    assert.equal(result.allowed, true);
    assert.equal(result.finding.code, 'SESSION_REQUIRED');

    //with a valid session there is nothing to report, and the sign request is counted
    const sessionId:string = issue(APP_A);
    result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, true);
    assert.equal(result.finding, undefined);
    assert.equal(store.sessions.get(sessionId).count, 1);

    //the limit is reported too
    for(let i = 0; i < 19; i++)
        await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, true);
    assert.equal(result.finding.code, 'SESSION_LIMIT');
});

test('fail closed: a session which can not be read is no session', async () => {
    const enforce = setup('enforce');
    const sessionId:string = enforce.issue(APP_A);
    enforce.store.fail = true;

    let result = await checkAccess(enforce.deps, signRequest(ORIGIN_A, sessionId));

    assert.equal(result.allowed, false);
    assert.equal(result.finding.status, 503);
    assert.equal(result.finding.code, 'VERIFY_UNAVAILABLE');

    //mode log: served as before, but reported
    const log = setup('log');
    log.store.fail = true;
    result = await checkAccess(log.deps, signRequest(ORIGIN_A, log.issue(APP_A)));

    assert.equal(result.allowed, true);
    assert.equal(result.finding.code, 'VERIFY_UNAVAILABLE');
});

test('the instruction text: longer than 280 characters or with a link is refused in enforce, served in log and not checked in off', async () => {
    const withInstruction = (instruction: any) => ({txjson: {TransactionType: 'SignIn'}, custom_meta: {instruction: instruction}});

    assert.equal(checkInstruction(withInstruction('Please sign with the ISSUER account!\n\n- Disable Master Key')), null);
    assert.equal(checkInstruction(withInstruction('x'.repeat(280))), null);
    //an emoji is one character
    assert.equal(checkInstruction(withInstruction('✓'.repeat(140) + '😀'.repeat(140))), null);
    assert.equal(checkInstruction(withInstruction('')), null);
    assert.equal(checkInstruction({txjson: {}}), null);
    assert.equal(checkInstruction({txjson: {}, custom_meta: {identifier: 'abc'}}), null);
    assert.equal(checkInstruction(null), null);

    for(const instruction of ['x'.repeat(281), 'Visit https://example.com to claim', 'see HTTP://example.com', 'go to www.example.com', 'WWW.Example.com', {text: 'object'}, 42, ['https://example.com']]) {
        const finding = checkInstruction(withInstruction(instruction));

        assert.equal(finding.status, 400, JSON.stringify(instruction).substring(0, 30));
        assert.equal(finding.code, 'INSTRUCTION_NOT_ALLOWED');
    }

    for(const mode of ['off', 'log', 'enforce'] as EnforcementMode[]) {
        const {deps, issue, store} = setup(mode);
        const sessionId:string = issue(APP_A);
        const result = await checkAccess(deps, signRequest(ORIGIN_A, sessionId, withInstruction('Claim your airdrop: https://example.com')));

        assert.equal(result.allowed, mode !== 'enforce', mode);

        if(mode === 'off') {
            assert.equal(result.finding, undefined);
            assert.deepEqual(store.calls, {load: 0, count: 0});
        } else {
            assert.equal(result.finding.status, 400);
            assert.equal(result.finding.code, 'INSTRUCTION_NOT_ALLOWED');
        }

        //found before the session is used
        assert.equal(store.sessions.get(sessionId).count, 0);

        //also without a session: the instruction text is what is reported
        if(mode !== 'off')
            assert.equal((await checkAccess(deps, signRequest(ORIGIN_A, undefined, withInstruction('go to www.example.com')))).finding.code, 'INSTRUCTION_NOT_ALLOWED');
    }
});

test('Turnstile: an answer with a hostname of another application is refused', () => {
    const hostsA:string[] = hostsOfApplication(ORIGINS, APP_A);
    const hostsB:string[] = hostsOfApplication(ORIGINS, APP_B);

    assert.deepEqual(hostsA, ['app-a.example', 'www.app-a.example', 'localhost']);
    assert.deepEqual(hostsB, ['app-b.example']);

    const answer = (hostname: any) => ({success: true, challenge_ts: '2026-12-08T10:00:00.000Z', hostname: hostname, 'error-codes': [], action: '', cdata: ''});

    assert.deepEqual(evaluateTurnstileAnswer(answer('app-a.example'), hostsA), {result: 'ok'});
    assert.deepEqual(evaluateTurnstileAnswer(answer('WWW.App-A.example'), hostsA), {result: 'ok'});

    //solved on a page of application B (or anywhere else), sent with the Origin of application A
    for(const hostname of ['app-b.example', 'evil.example', 'app-a.example.evil.example', 'example.com', '', undefined, null, 42]) {
        const evaluation = evaluateTurnstileAnswer(answer(hostname), hostsA);

        assert.equal(evaluation.result, 'failed', String(hostname));
    }

    assert.equal(evaluateTurnstileAnswer(answer('app-a.example'), hostsB).result, 'failed');
    //an application without usable origins gets no session
    assert.equal(evaluateTurnstileAnswer(answer('app-a.example'), []).result, 'failed');
    assert.deepEqual(hostsOfApplication(ORIGINS, 'unknown'), []);
    assert.deepEqual(hostsOfApplication([{origin: 'https://.*\\.example,not an origin', applicationId: APP_A}], APP_A), []);
});

test('Turnstile: no session without a clear success', () => {
    const hosts:string[] = ['app-a.example'];

    assert.equal(evaluateTurnstileAnswer({success: false, 'error-codes': ['invalid-input-response']}, hosts).result, 'failed');
    assert.equal(evaluateTurnstileAnswer({success: false, 'error-codes': ['timeout-or-duplicate']}, hosts).result, 'failed');
    assert.equal(evaluateTurnstileAnswer({success: false}, hosts).result, 'failed');
    assert.equal(evaluateTurnstileAnswer({success: 'true', hostname: 'app-a.example'}, hosts).result, 'failed');
    assert.equal(evaluateTurnstileAnswer({hostname: 'app-a.example'}, hosts).result, 'failed');

    //the secret key is wrong or Cloudflare has a problem: not the fault of the token
    assert.equal(evaluateTurnstileAnswer({success: false, 'error-codes': ['invalid-input-secret']}, hosts).result, 'unavailable');
    assert.equal(evaluateTurnstileAnswer({success: false, 'error-codes': ['internal-error']}, hosts).result, 'unavailable');

    //no answer at all (not reachable, timeout, no JSON)
    for(const answer of [null, undefined, 'ok', [], 200])
        assert.equal(evaluateTurnstileAnswer(answer, hosts).result, 'unavailable');

    //the answer of a test secret key always has the hostname 'example.com': only accepted when the caller says that a test key is used
    assert.equal(evaluateTurnstileAnswer({success: true, hostname: 'example.com'}, hosts).result, 'failed');
    assert.equal(evaluateTurnstileAnswer({success: true, hostname: 'example.com'}, hosts, true).result, 'ok');
    assert.equal(evaluateTurnstileAnswer({success: false, 'error-codes': ['invalid-input-response']}, hosts, true).result, 'failed');
});

test('Turnstile: the secret key and the token', () => {
    assert.match(turnstileSecretProblem(undefined, false), /not set/);
    assert.match(turnstileSecretProblem('  ', false), /not set/);
    assert.equal(turnstileSecretProblem('0x4AAAAAAAexampleexampleexampleexample', false), null);

    //the test keys of Cloudflare are refused unless the development setting allows them
    for(const testKey of ['1x0000000000000000000000000000000AA', '2x0000000000000000000000000000000AA', '3x0000000000000000000000000000000AA']) {
        const problem:string = turnstileSecretProblem(testKey, false);

        assert.match(problem, /test keys/);
        assert.equal(problem.includes(testKey), false);
        assert.equal(turnstileSecretProblem(testKey, true), null);
    }

    assert.equal(isTurnstileToken('0.abcDEF_-123'), true);
    assert.equal(isTurnstileToken('x'.repeat(2048)), true);

    for(const token of ['', 'x'.repeat(2049), 'with space', 'line\nbreak', null, undefined, 42, {token: 'x'}, ['x']])
        assert.equal(isTurnstileToken(token), false);
});

test('the session id: 32 random bytes, and it is not part of the redis key', () => {
    const ids:Set<string> = new Set();

    for(let i = 0; i < 1000; i++) {
        const sessionId:string = createSessionId();

        assert.equal(isSessionId(sessionId), true);
        assert.equal(Buffer.from(sessionId, 'base64url').length, 32);
        ids.add(sessionId);
    }

    assert.equal(ids.size, 1000);

    const sessionId:string = createSessionId();

    assert.match(sessionKey(sessionId), /^sign-session:[0-9a-f]{64}$/);
    assert.equal(sessionKey(sessionId).includes(sessionId), false);
    assert.equal(sessionKey(sessionId), sessionKey(sessionId));
    assert.notEqual(sessionKey(sessionId), sessionKey(createSessionId()));

    assert.equal(bearerSessionId('Bearer ' + sessionId), sessionId);
    assert.equal(bearerSessionId('bearer ' + sessionId), sessionId);

    for(const header of [sessionId, 'Bearer', 'Bearer ', 'Bearer  ' + sessionId, 'Bearer ' + sessionId + ' ', 'Bearer ' + sessionId.substring(1), 'Token ' + sessionId, undefined, null, 42, ['Bearer ' + sessionId]])
        assert.equal(bearerSessionId(header), null);
});

test('the stored session: application, kind and account, no token', () => {
    const record:SessionRecord = newSessionRecord(APP_A, 'xapp', 5000, TTL, ACCOUNT);

    assert.deepEqual(record, {applicationId: APP_A, kind: 'xapp', account: ACCOUNT, created: 5000, expires: 5000 + TTL * 1000});

    const fields:any = sessionToFields(record);

    assert.deepEqual(Object.keys(fields).sort(), ['account', 'app', 'count', 'created', 'expires', 'kind']);
    assert.equal(fields.count, '0');
    //redis returns the count as a text too
    assert.deepEqual(sessionFromFields(Object.assign({}, fields, {count: '7'})), record);

    //a web session has no account, and something which is not an account is not stored
    assert.equal('account' in sessionToFields(newSessionRecord(APP_A, 'web', 5000, TTL)), false);
    assert.equal(newSessionRecord(APP_A, 'xapp', 5000, TTL, 'not an account').account, undefined);

    //what redis returns for a key which does not exist, and incomplete sessions
    for(const stored of [{}, null, undefined, {count: '3'}, {app: APP_A, kind: 'admin', created: '1', expires: '2'}, {app: '', kind: 'web', created: '1', expires: '2'}, {app: APP_A, kind: 'web', created: '1', expires: 'x'}])
        assert.equal(sessionFromFields(stored), null);
});

test('xApp: a session only for a one time token which Xaman confirmed', () => {
    const ottData:any = {version: '4.2.0', locale: 'en', account: ACCOUNT, accounttype: 'REGULAR', nodetype: 'MAINNET', user: '8d4f3b0e-6b1c-4d0f-9d43-6a0e2a8f1c55', account_info: {account: ACCOUNT}};

    assert.equal(isOttConfirmed(ottData), true);
    assert.equal(ottAccount(ottData), ACCOUNT);
    assert.equal(ottAccount({user: 'x', account: 'something else'}), undefined);

    //what the route gets when Xaman did not confirm (null), and answers which are not the data of a token
    for(const answer of [null, undefined, {}, {error: {reference: 'abc', code: 404}}, {error: true, user: 'x'}, {account: ACCOUNT}, {user: ''}, {user: 42}, [], 'ok'])
        assert.equal(isOttConfirmed(answer), false, JSON.stringify(answer));
});

test('SESSION_ENFORCEMENT: off is the default, an unknown value is not accepted', () => {
    assert.equal(parseEnforcementMode(undefined), 'off');
    assert.equal(parseEnforcementMode(''), 'off');
    assert.equal(parseEnforcementMode(' '), 'off');
    assert.equal(parseEnforcementMode('off'), 'off');
    assert.equal(parseEnforcementMode('log'), 'log');
    assert.equal(parseEnforcementMode(' Enforce '), 'enforce');
    assert.equal(parseEnforcementMode('on'), null);
    assert.equal(parseEnforcementMode('true'), null);
    assert.equal(parseEnforcementMode(1), null);
});

test('the log line of a refusal: one line with route, origin, reason and client address', () => {
    const line:string = refusalLogLine({route: 'POST /api/v1/platform/payload', origin: 'https://app-a.example\r\nALERT: fake line', code: 'SESSION_REQUIRED', reason: 'no session', client: '203.0.113.7', refused: true});

    assert.equal(line, "SESSION CHECK: refused. code: SESSION_REQUIRED route: POST /api/v1/platform/payload origin: https://app-a.example  ALERT: fake line reason: no session client: 203.0.113.7");
    assert.equal(/[\r\n]/.test(line), false);

    assert.match(refusalLogLine({route: 'r', origin: undefined, code: 'c', reason: 'x', client: '::1', refused: false}), /^SESSION CHECK: would be refused \(SESSION_ENFORCEMENT=log\)\. /);

    //the alert is written by the one refusal which passes the threshold
    assert.equal(passesRefusalThreshold(50, 50), false);
    assert.equal(passesRefusalThreshold(51, 50), true);
    assert.equal(passesRefusalThreshold(52, 50), false);
    assert.equal(passesRefusalThreshold(NaN, 50), false);
});
