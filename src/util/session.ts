import * as crypto from 'crypto';
import { clean } from './logging';

//rules for the sessions which give the permission to create sign requests. No database / network access in here: everything from outside is passed in.
//An 'Origin' header only says which application is meant (any program can send it). The permission comes from a short lived session, which is issued
// - to a website for a Cloudflare Turnstile token ('POST /api/v1/session')
// - to an xApp for the one time token of Xaman ('platform/xapp/ott/*')
//Both instances (XRPL and Xahau) use this file unchanged and the same redis: a session of one instance is accepted by the other one for the same application.

export type SessionKind = 'web' | 'xapp';
export type EnforcementMode = 'off' | 'log' | 'enforce';

export interface SessionRecord {
    applicationId: string,
    kind: SessionKind,
    //xApp sessions: the wallet account from the answer of Xaman. The Xaman user token is never stored
    account?: string,
    //milliseconds since 1970
    created: number,
    expires: number
}

export interface SessionLimits {
    ttlSeconds: number,
    //sign requests per session
    maxPayloadsWeb: number,
    maxPayloadsXapp: number
}

//SESSION_ENFORCEMENT: not set = 'off'. Returns null for a value which is not known
export function parseEnforcementMode(value: any): EnforcementMode {
    if(value == null || (typeof value === 'string' && value.trim().length == 0))
        return 'off';

    if(typeof value !== 'string')
        return null;

    const mode:string = value.trim().toLowerCase();

    return (mode === 'off' || mode === 'log' || mode === 'enforce') ? mode : null;
}

//the session id

//32 random bytes, base64url (43 characters)
export function createSessionId(): string {
    return crypto.randomBytes(32).toString('base64url');
}

export function isSessionId(value: any): boolean {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

//the redis key of a session. Same format on both instances, without a prefix of the instance.
//The key is made of a hash of the id: someone who can read the keys of redis can not use the sessions
export const SESSION_KEY_PREFIX = 'sign-session:';

export function sessionKey(sessionId: string): string {
    return SESSION_KEY_PREFIX + crypto.createHash('sha256').update(String(sessionId)).digest('hex');
}

//the session id of the header 'Authorization: Bearer <id>'. null if there is none or if it does not have the format of a session id
export function bearerSessionId(authorization: any): string {
    if(typeof authorization !== 'string')
        return null;

    const match:RegExpMatchArray = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/i);

    return match && isSessionId(match[1]) ? match[1] : null;
}

export function isWalletAccount(value: any): boolean {
    return typeof value === 'string' && /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(value);
}

export function newSessionRecord(applicationId: string, kind: SessionKind, now: number, ttlSeconds: number, account?: any): SessionRecord {
    let record:SessionRecord = {applicationId: applicationId, kind: kind, created: now, expires: now + ttlSeconds * 1000};

    if(isWalletAccount(account))
        record.account = account;

    return record;
}

//the session as it is stored in redis (a hash, next to these fields it has the field 'count': the number of sign requests of the session)
export function sessionToFields(record: SessionRecord): any {
    let fields:any = {app: record.applicationId, kind: record.kind, created: String(record.created), expires: String(record.expires), count: '0'};

    if(record.account)
        fields.account = record.account;

    return fields;
}

//null if the fields are not a complete session
export function sessionFromFields(fields: any): SessionRecord {
    if(!fields || typeof fields !== 'object')
        return null;

    const created:number = Number(fields.created);
    const expires:number = Number(fields.expires);

    if(typeof fields.app !== 'string' || fields.app.length == 0 || (fields.kind !== 'web' && fields.kind !== 'xapp')
        || !Number.isFinite(created) || !Number.isFinite(expires) || expires <= 0)
        return null;

    let record:SessionRecord = {applicationId: fields.app, kind: fields.kind, created: created, expires: expires};

    if(isWalletAccount(fields.account))
        record.account = fields.account;

    return record;
}

export function maxPayloadsOfSession(kind: SessionKind, limits: SessionLimits): number {
    return kind === 'xapp' ? limits.maxPayloadsXapp : limits.maxPayloadsWeb;
}

//something a request is refused for. In mode 'log' it is only written to the log (except 'always')
export interface Finding {
    //http status and code of the answer
    status: number,
    code: string,
    //for the log
    reason: string,
    //true: refused in every mode (does not follow SESSION_ENFORCEMENT)
    always?: boolean
}

function sessionRequired(reason: string): Finding {
    return {status: 401, code: 'SESSION_REQUIRED', reason: reason};
}

//checks a stored session against the application of the request. null: the session is valid for that application
export function evaluateSession(record: SessionRecord, applicationId: string, now: number): Finding {
    if(!record)
        return sessionRequired("session is unknown or expired");

    if(!(record.expires > now))
        return sessionRequired("session is expired");

    if(typeof applicationId !== 'string' || applicationId.length == 0 || record.applicationId !== applicationId)
        return sessionRequired("session belongs to another application");

    return null;
}

//BE-8: a user token which the caller put into the payload is never used. Returns true if there was one
export function stripCallerUserToken(payload: any): boolean {
    if(!payload || typeof payload !== 'object' || !('user_token' in payload))
        return false;

    delete payload.user_token;

    return true;
}

//BE-11: the text which Xaman shows with the sign request
export const INSTRUCTION_MAX_LENGTH = 280;

//null: the instruction text of the payload is accepted (or there is none)
export function checkInstruction(payload: any): Finding {
    const instruction:any = payload && typeof payload === 'object' && payload.custom_meta && typeof payload.custom_meta === 'object' ? payload.custom_meta.instruction : null;

    if(instruction == null)
        return null;

    if(typeof instruction !== 'string')
        return {status: 400, code: 'INSTRUCTION_NOT_ALLOWED', reason: "instruction text is not a string", always: true};

    //characters, not UTF-16 units (an emoji is one character)
    const length:number = Array.from(instruction).length;

    if(length > INSTRUCTION_MAX_LENGTH)
        return {status: 400, code: 'INSTRUCTION_NOT_ALLOWED', reason: "instruction text has " + length + " characters (max. " + INSTRUCTION_MAX_LENGTH + ")", always: true};

    if(/https?:\/\/|www\./i.test(instruction))
        return {status: 400, code: 'INSTRUCTION_NOT_ALLOWED', reason: "instruction text contains a link", always: true};

    return null;
}

function normalizeTransactionType(type: any): string {
    return typeof type === 'string' ? type.trim().toLowerCase() : null;
}

//BE-9 and BE-10: what the application (its entry in the AllowedOrigins collection) is allowed to request.
// - options.isRawTrx / options.issuing switch off the destination account and the amount which the server sets for payments: only for applications
//   with 'allowRawTrx' / 'allowIssuing' (missing = false)
// - 'allowedTransactionTypes' (missing = all types): the transaction type of the sign request has to be in the list (upper / lower case is ignored)
//null: nothing to complain about
export function checkPayloadPermissions(payload: any, options: any, originProperties: any): Finding {
    const properties:any = originProperties && typeof originProperties === 'object' ? originProperties : {};

    if(options && typeof options === 'object') {
        if(options.isRawTrx && properties.allowRawTrx !== true)
            return {status: 403, code: 'OPTION_NOT_ALLOWED', reason: "option 'isRawTrx' is not allowed for the application"};

        if(options.issuing && properties.allowIssuing !== true)
            return {status: 403, code: 'OPTION_NOT_ALLOWED', reason: "option 'issuing' is not allowed for the application"};
    }

    if(properties.allowedTransactionTypes != null) {
        //a value which is not a list allows nothing
        const allowed:string[] = Array.isArray(properties.allowedTransactionTypes) ? properties.allowedTransactionTypes.map(normalizeTransactionType).filter(type => type) : [];
        const type:string = payload && typeof payload === 'object' && payload.txjson && typeof payload.txjson === 'object' ? normalizeTransactionType(payload.txjson.TransactionType) : null;

        if(!type || !allowed.includes(type))
            return {status: 403, code: 'TRANSACTION_TYPE_NOT_ALLOWED', reason: "transaction type '" + clean(type, 40) + "' is not allowed for the application"};
    }

    return null;
}

//the check of a request

export interface SessionStore {
    //the stored session. null if there is none (unknown or expired)
    load(sessionId: string): Promise<SessionRecord>,
    //counts one sign request (one atomic step in redis). Returns the number of sign requests of the session including this one, -1 if the session does not exist any more
    countSignRequest(sessionId: string): Promise<number>
}

//everything the check needs from outside (settings, database, redis)
export interface AccessDeps {
    mode: EnforcementMode,
    limits: SessionLimits,
    store: SessionStore,
    //the application of an origin (AllowedOrigins collection), null if there is none
    getApplicationId(origin: string): Promise<string>,
    getOriginProperties(applicationId: string): Promise<any>,
    now(): number
}

export interface AccessRequest {
    //the headers 'Origin' and 'Authorization' of the request
    origin: any,
    authorization: any,
    //set for a request which creates a sign request: the instruction text, the options and the transaction type are checked and the request is counted
    signRequest?: {payload: any, options: any}
}

export interface AccessResult {
    //false: the request has to be refused with the status and the code of 'finding'
    allowed: boolean,
    //what was found. With allowed = true: mode 'log', it is only written to the log
    finding?: Finding,
    applicationId?: string,
    session?: SessionRecord
}

//BE-4: the check of a protected route.
// - mode 'off': nothing is checked (and redis is not asked)
// - the request needs a valid session ('Authorization: Bearer <id>') of the application its 'Origin' belongs to
// - a request which creates a sign request: the application has to be allowed to use the options and the transaction type, and the sign request is counted.
//   The count is the last step, so a request which is refused for another reason does not use up the session
// - mode 'log': what would be refused is reported in 'finding', the request is allowed
//The instruction text of a sign request is checked in every mode.
//Fail closed: if the session can not be read (redis not available), nothing is assumed and the request is refused in mode 'enforce'
export async function checkAccess(deps: AccessDeps, request: AccessRequest): Promise<AccessResult> {
    if(request.signRequest) {
        const instruction:Finding = checkInstruction(request.signRequest.payload);

        if(instruction)
            return {allowed: false, finding: instruction};
    }

    if(deps.mode !== 'log' && deps.mode !== 'enforce')
        return {allowed: true};

    let result:AccessResult = {allowed: true};
    let finding:Finding;

    try {
        finding = await findViolation(deps, request, result);
    } catch(err) {
        finding = {status: 503, code: 'VERIFY_UNAVAILABLE', reason: "session could not be checked: " + clean(err && err.message ? err.message : err, 100)};
    }

    if(finding) {
        result.finding = finding;
        result.allowed = deps.mode !== 'enforce';
    }

    return result;
}

async function findViolation(deps: AccessDeps, request: AccessRequest, result: AccessResult): Promise<Finding> {
    //the origin only tells which application is meant
    const applicationId:string = typeof request.origin === 'string' && request.origin.length > 0 ? await deps.getApplicationId(request.origin) : null;

    if(!applicationId)
        return {status: 403, code: 'ORIGIN_NOT_ALLOWED', reason: request.origin ? "origin does not belong to an application" : "no origin"};

    result.applicationId = applicationId;

    const sessionId:string = bearerSessionId(request.authorization);

    if(!sessionId)
        return sessionRequired(request.authorization ? "authorization header is not a session" : "no session");

    const record:SessionRecord = await deps.store.load(sessionId);
    const invalid:Finding = evaluateSession(record, applicationId, deps.now());

    if(invalid)
        return invalid;

    result.session = record;

    if(!request.signRequest)
        return null;

    const notPermitted:Finding = checkPayloadPermissions(request.signRequest.payload, request.signRequest.options, await deps.getOriginProperties(applicationId));

    if(notPermitted)
        return notPermitted;

    const count:number = await deps.store.countSignRequest(sessionId);

    if(!Number.isInteger(count) || count < 1)
        return sessionRequired("session is unknown or expired");

    if(count > maxPayloadsOfSession(record.kind, deps.limits))
        return {status: 401, code: 'SESSION_LIMIT', reason: "sign request limit of the session is reached (" + maxPayloadsOfSession(record.kind, deps.limits) + ")"};

    return null;
}

//sessions for xApps (BE-2)

//true if Xaman confirmed the one time token: the answer is the data of the token (it always has the id of the user), not an error
export function isOttConfirmed(ottData: any): boolean {
    return ottData != null && typeof ottData === 'object' && !Array.isArray(ottData) && !ottData.error
        && typeof ottData.user === 'string' && ottData.user.length > 0;
}

//the wallet account of the answer of Xaman, undefined if there is none
export function ottAccount(ottData: any): string {
    return ottData && isWalletAccount(ottData.account) ? ottData.account : undefined;
}

//sessions for websites (BE-1): Cloudflare Turnstile

//the secret keys which Cloudflare publishes for tests. They accept a dummy token which everybody knows
export const TURNSTILE_TEST_SECRET_KEYS:string[] = ['1x0000000000000000000000000000000AA', '2x0000000000000000000000000000000AA', '3x0000000000000000000000000000000AA'];
//a token has at most 2048 characters (documentation of Cloudflare)
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;

export function isTurnstileTestSecret(secret: any): boolean {
    return typeof secret === 'string' && TURNSTILE_TEST_SECRET_KEYS.includes(secret.trim());
}

//null: the secret key can be used. Otherwise the reason why no token is verified with it (the key itself is never part of the text)
export function turnstileSecretProblem(secret: any, allowTestKeys: boolean): string {
    if(typeof secret !== 'string' || secret.trim().length == 0)
        return "TURNSTILE_SECRET_KEY is not set";

    if(isTurnstileTestSecret(secret) && allowTestKeys !== true)
        return "TURNSTILE_SECRET_KEY is one of the published test keys of Cloudflare";

    return null;
}

export function isTurnstileToken(token: any): boolean {
    return typeof token === 'string' && token.length > 0 && token.length <= TURNSTILE_MAX_TOKEN_LENGTH && /^[\x21-\x7e]+$/.test(token);
}

//the host of an origin of the AllowedOrigins collection. null for an entry which is not exactly an origin
//(a pattern like 'https://.*\.example.com' can be read as an url, but it is not the origin of that url)
export function hostOfOrigin(origin: any): string {
    if(typeof origin !== 'string')
        return null;

    try {
        const url:URL = new URL(origin.trim());

        return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin.trim() && url.hostname.length > 0 ? url.hostname.toLowerCase() : null;
    } catch(err) {
        return null;
    }
}

//the hosts of all origins of one application. allOrigins: the entries of the AllowedOrigins collection (their 'origin' is a comma separated list)
export function hostsOfApplication(allOrigins: any[], applicationId: string): string[] {
    let hosts:string[] = [];

    if(!Array.isArray(allOrigins) || typeof applicationId !== 'string' || applicationId.length == 0)
        return hosts;

    for(let i = 0; i < allOrigins.length; i++) {
        const entry:any = allOrigins[i];

        if(!entry || entry.applicationId !== applicationId || typeof entry.origin !== 'string')
            continue;

        const origins:string[] = entry.origin.split(',');

        for(let j = 0; j < origins.length; j++) {
            const host:string = hostOfOrigin(origins[j]);

            if(host && !hosts.includes(host))
                hosts.push(host);
        }
    }

    return hosts;
}

//error codes of Cloudflare which are not caused by the token: the secret key is wrong or Cloudflare has a problem
const TURNSTILE_ERRORS_OF_THE_SERVICE:string[] = ['missing-input-secret', 'invalid-input-secret', 'internal-error'];

export interface TurnstileEvaluation {
    // 'ok': a session can be issued. 'failed': the token is not accepted. 'unavailable': the token could not be verified
    result: 'ok' | 'failed' | 'unavailable',
    reason?: string
}

//evaluates the answer of the siteverify API of Cloudflare. A session is only issued for a clear success:
//'success' is true and the token was solved on a host of the application which the request is made for (applicationHosts).
//testKey: the answer was made with a test secret key (development setting). Such an answer always has the hostname 'example.com', so it is not compared
export function evaluateTurnstileAnswer(answer: any, applicationHosts: string[], testKey?: boolean): TurnstileEvaluation {
    if(!answer || typeof answer !== 'object' || Array.isArray(answer))
        return {result: 'unavailable', reason: "no usable answer of Cloudflare"};

    if(answer.success !== true) {
        const codes:string[] = Array.isArray(answer['error-codes']) ? answer['error-codes'].filter(code => typeof code === 'string').map(code => clean(code, 40)) : [];
        const reason:string = "token not accepted by Cloudflare (" + (codes.length > 0 ? codes.slice(0, 5).join(', ') : "no error code") + ")";

        return {result: codes.some(code => TURNSTILE_ERRORS_OF_THE_SERVICE.includes(code)) ? 'unavailable' : 'failed', reason: reason};
    }

    if(testKey === true)
        return {result: 'ok'};

    const hostname:string = typeof answer.hostname === 'string' ? answer.hostname.trim().toLowerCase() : null;

    if(!hostname || !Array.isArray(applicationHosts) || !applicationHosts.includes(hostname))
        return {result: 'failed', reason: "token was solved on a host which does not belong to the application (" + clean(hostname, 100) + ")"};

    return {result: 'ok'};
}

//BE-14: refused requests

export interface RefusalInfo {
    //method and pattern of the route, e.g. 'POST /api/v1/platform/payload'
    route: string,
    origin: any,
    code: string,
    reason: string,
    client: any,
    //false: mode 'log', the request was served
    refused: boolean
}

//the one line which is written for a refused request (and for a request which would be refused in mode 'enforce').
//Tokens, session ids and secret keys are never part of it: the caller only passes the values above
export function refusalLogLine(info: RefusalInfo): string {
    return "SESSION CHECK: " + (info.refused ? "refused" : "would be refused (SESSION_ENFORCEMENT=log)") + ". code: " + clean(info.code, 40) + " route: " + clean(info.route, 120)
        + " origin: " + clean(info.origin, 200) + " reason: " + clean(info.reason, 300) + " client: " + clean(info.client, 100);
}

//true for the one refusal which passes the threshold: the count is increased atomically, so exactly one process sees this value
export function passesRefusalThreshold(count: number, threshold: number): boolean {
    return Number.isInteger(count) && count === threshold + 1;
}
