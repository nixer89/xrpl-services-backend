import * as net from 'net';
import * as dns from 'dns';
import * as https from 'https';
import * as crypto from 'crypto';
import * as fetch from 'node-fetch';

//helpers added by the security audit (XSV-01, XSV-02, XSV-05, XSV-18, XSV-20)

export class RequestNotAllowedError extends Error {}

//constant time string comparison (XSV-20)
export function safeEqual(a: any, b: any): boolean {
    if(typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0)
        return false;

    const hashA = crypto.createHash('sha256').update(a).digest();
    const hashB = crypto.createHash('sha256').update(b).digest();

    return crypto.timingSafeEqual(hashA, hashB);
}

//origin allow-list check, used for CORS and for the onRequest hook (XSV-02, XSV-18)
//plain entries are matched exactly. Only entries containing regex meta characters are used as (fully anchored) patterns
//the origins (exact origins or patterns) which are accepted for requests from browsers.
//requireHttps = false: all of them. requireHttps = true: only entries which start with 'https://', plus the entries which are listed in exceptions
export function filterAllowedOrigins(origins: string[], requireHttps: boolean, exceptions: string[]): {accepted: string[], ignored: string[]} {
    let accepted:string[] = [];
    let ignored:string[] = [];

    if(!Array.isArray(origins))
        return {accepted: accepted, ignored: ignored};

    for(let i = 0; i < origins.length; i++) {
        let origin:any = origins[i];

        if(typeof origin !== 'string' || origin.length == 0)
            continue;

        if(!requireHttps || origin.startsWith('https://') || (Array.isArray(exceptions) && exceptions.includes(origin)))
            accepted.push(origin);
        else
            ignored.push(origin);
    }

    return {accepted: accepted, ignored: ignored};
}

export function isOriginAllowed(origin: any, allowedOrigins: string[]): boolean {
    if(typeof origin !== 'string' || !allowedOrigins)
        return false;

    if(allowedOrigins.includes(origin))
        return true;

    for(let i = 0; i < allowedOrigins.length; i++) {
        if(/[\\^$*+?()[\]{}|]/.test(allowedOrigins[i])) {
            try {
                if(new RegExp('^(?:' + allowedOrigins[i] + ')$').test(origin))
                    return true;
            } catch(err) {
                //invalid pattern -> no match
            }
        }
    }

    return false;
}

//true for a HEAD request to the API. The API has no HEAD routes of its own: the framework would answer HEAD with the handler of the GET route
//and count it separately from GET. routeUrl is the pattern of the route which was matched (undefined if there is none), requestPath the path as it was sent
export function isHeadRequestToApi(method: any, routeUrl: any, requestPath: any): boolean {
    if(typeof method !== 'string' || method.toUpperCase() !== 'HEAD')
        return false;

    return (typeof routeUrl === 'string' && routeUrl.startsWith('/api/')) || (typeof requestPath === 'string' && requestPath.startsWith('/api/'));
}

//escrow data taken from the (client supplied) custom_meta.blob of a payload (XSV-05, XSV-29)
export function isValidEscrowReference(escrow: any): boolean {
    return escrow != null && typeof escrow === 'object'
        && typeof escrow.account === 'string' && /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(escrow.account)
        && Number.isInteger(escrow.sequence) && escrow.sequence > 0
        && typeof escrow.testnet === 'boolean';
}

//value of an own property of an object. Keys which come from a client (referer, origin, ...) never reach the prototype chain this way
export function getOwnValue(map: any, key: any): any {
    if(map == null || typeof map !== 'object' || typeof key !== 'string')
        return undefined;

    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

//lookup in a configuration map of the AllowedOrigins collection (destinationAccount, fixAmount, payloadValidationTimeframe).
//The keys of these maps are: the full referer url, '<origin>/*' or '*'. The first entry (in this order) which has a value is returned.
export function getValueForReferer(map: any, referer: any, origin: any): any {
    return getOwnValue(map, referer) || getOwnValue(map, origin + '/*') || getOwnValue(map, '*') || undefined;
}

//limits for the bodies of the xApp event / push relay ('xapp/event', 'xapp/push')
export const XAPP_RELAY_MAX_USER_TOKEN_LENGTH = 128;
export const XAPP_RELAY_MAX_SUBTITLE_LENGTH = 300;
export const XAPP_RELAY_MAX_BODY_LENGTH = 2000;
export const XAPP_RELAY_MAX_DATA_SIZE = 8192;
export const XAPP_RELAY_MAX_TOTAL_SIZE = 16384;

//type and size check for the body of the xApp event / push relay. Returns null if the body is accepted, otherwise the reason
export function validateXappRelayBody(body: any): string {
    if(body == null || typeof body !== 'object' || Array.isArray(body))
        return "body has to be a JSON object";

    if(typeof body.user_token !== 'string' || !/^[\x21-\x7e]+$/.test(body.user_token) || body.user_token.length > XAPP_RELAY_MAX_USER_TOKEN_LENGTH)
        return "user_token has to be a string without spaces (max. " + XAPP_RELAY_MAX_USER_TOKEN_LENGTH + " characters)";

    if(typeof body.subtitle !== 'string' || body.subtitle.length == 0 || body.subtitle.length > XAPP_RELAY_MAX_SUBTITLE_LENGTH)
        return "subtitle has to be a string (max. " + XAPP_RELAY_MAX_SUBTITLE_LENGTH + " characters)";

    if(body.body != null && (typeof body.body !== 'string' || body.body.length > XAPP_RELAY_MAX_BODY_LENGTH))
        return "body has to be a string (max. " + XAPP_RELAY_MAX_BODY_LENGTH + " characters)";

    if(body.silent != null && typeof body.silent !== 'boolean')
        return "silent has to be a boolean";

    try {
        if(body.data != null && (typeof body.data !== 'object' || Array.isArray(body.data) || Buffer.byteLength(JSON.stringify(body.data), 'utf8') > XAPP_RELAY_MAX_DATA_SIZE))
            return "data has to be a JSON object (max. " + XAPP_RELAY_MAX_DATA_SIZE + " bytes)";

        if(Buffer.byteLength(JSON.stringify(body), 'utf8') > XAPP_RELAY_MAX_TOTAL_SIZE)
            return "request is too large (max. " + XAPP_RELAY_MAX_TOTAL_SIZE + " bytes)";
    } catch(err) {
        return "body has to be a JSON object";
    }

    return null;
}

export function normalizeIpAddress(ip: any): string {
    if(typeof ip !== 'string')
        return '';

    let trimmed:string = ip.trim();

    //IPv4 address of a dual stack socket
    return trimmed.toLowerCase().startsWith('::ffff:') && net.isIPv4(trimmed.substring(7)) ? trimmed.substring(7) : trimmed;
}

const loopbackAddresses = new net.BlockList();
loopbackAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackAddresses.addAddress('::1', 'ipv6');

export function isLoopbackAddress(ip: string): boolean {
    const family = net.isIP(ip);

    return family === 4 ? loopbackAddresses.check(ip, 'ipv4') : (family === 6 ? loopbackAddresses.check(ip, 'ipv6') : false);
}

//true if the request was sent by the reverse proxy on this host or by one of the configured proxies. Only then the headers of the request are looked at
export function isTrustedProxy(peerAddress: any, trustedProxies: string[]): boolean {
    const peer:string = normalizeIpAddress(peerAddress);

    return peer.length > 0 && (isLoopbackAddress(peer) || (Array.isArray(trustedProxies) && trustedProxies.some(proxy => normalizeIpAddress(proxy) === peer)));
}

//an address from a header: one plain IPv4 / IPv6 address (no list, no zone, no port). Everything else: null
function headerIpAddress(value: any): string {
    const address:string = normalizeIpAddress(value);

    return /^[0-9a-fA-F:.]+$/.test(address) && net.isIP(address) ? address : null;
}

//a two character country code as it is sent by Cloudflare ('cf-ipcountry': ISO 3166-1 alpha-2, 'XX' = unknown, 'T1' = Tor). Everything else: null
export function parseCountryCode(value: any): string {
    if(typeof value !== 'string')
        return null;

    const code:string = value.trim().toUpperCase();

    return /^[A-Z][A-Z0-9]$/.test(code) ? code : null;
}

export interface ClientInfo {
    //the address of the client. It is the key of the rate limits and the address which is stored as address of a payer
    address: string,
    //country of the client as told by Cloudflare, null if it is not known
    country: string,
    //the request reached the reverse proxy from an address of Cloudflare
    viaCloudflare: boolean,
    //the request came from a trusted reverse proxy which did not tell the address which connected to it (no valid 'x-real-ip')
    proxyWithoutAddress: boolean
}

//address and country of the client of a request. A client must not be able to choose them, no matter how it reaches the server:
// - the request does not come from a trusted reverse proxy (loopback or trustedProxies): the address of the peer counts, all headers are ignored
// - it comes from a trusted reverse proxy: the proxy tells the address which connected to it in 'x-real-ip'
//    - that address belongs to Cloudflare (isCloudflareAddress): the client is the one Cloudflare tells in 'cf-connecting-ip', its country the one in 'cf-ipcountry'
//    - any other address: that address is the client. 'cf-connecting-ip' and 'cf-ipcountry' were set by the client itself and are ignored
//    - no valid 'x-real-ip': the address of the peer counts (all such requests are one client)
export function getClientInfo(peerAddress: any, headers: any, trustedProxies: string[], isCloudflareAddress: (address: string) => boolean): ClientInfo {
    const peer:string = normalizeIpAddress(peerAddress);
    const peerOrUnknown:string = peer.length > 0 ? peer : 'unknown';

    if(!headers || !isTrustedProxy(peer, trustedProxies))
        return {address: peerOrUnknown, country: null, viaCloudflare: false, proxyWithoutAddress: false};

    const connectingAddress:string = headerIpAddress(headers['x-real-ip']);

    if(!connectingAddress)
        return {address: peerOrUnknown, country: null, viaCloudflare: false, proxyWithoutAddress: true};

    if(typeof isCloudflareAddress === 'function' && isCloudflareAddress(connectingAddress) === true)
        return {address: headerIpAddress(headers['cf-connecting-ip']) || connectingAddress, country: parseCountryCode(headers['cf-ipcountry']), viaCloudflare: true, proxyWithoutAddress: false};

    return {address: connectingAddress, country: null, viaCloudflare: false, proxyWithoutAddress: false};
}

const blockedV4 = new net.BlockList();
blockedV4.addSubnet('0.0.0.0', 8, 'ipv4');
blockedV4.addSubnet('10.0.0.0', 8, 'ipv4');
blockedV4.addSubnet('100.64.0.0', 10, 'ipv4');
blockedV4.addSubnet('127.0.0.0', 8, 'ipv4');
blockedV4.addSubnet('169.254.0.0', 16, 'ipv4'); //link local, cloud metadata
blockedV4.addSubnet('172.16.0.0', 12, 'ipv4');
blockedV4.addSubnet('192.0.0.0', 24, 'ipv4');
blockedV4.addSubnet('192.0.2.0', 24, 'ipv4');
blockedV4.addSubnet('192.88.99.0', 24, 'ipv4');
blockedV4.addSubnet('192.168.0.0', 16, 'ipv4');
blockedV4.addSubnet('198.18.0.0', 15, 'ipv4');
blockedV4.addSubnet('198.51.100.0', 24, 'ipv4');
blockedV4.addSubnet('203.0.113.0', 24, 'ipv4');
blockedV4.addSubnet('224.0.0.0', 3, 'ipv4'); //multicast, reserved, broadcast

//IPv6: only global unicast (2000::/3) is allowed. That excludes ::, ::1, ::ffff:0:0/96 (mapped IPv4), 64:ff9b::/96, fc00::/7, fe80::/10, ff00::/8
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

const blockedV6 = new net.BlockList();
blockedV6.addSubnet('2001::', 32, 'ipv6'); //teredo
blockedV6.addSubnet('2001:db8::', 32, 'ipv6'); //documentation
blockedV6.addSubnet('2002::', 16, 'ipv6'); //6to4 (embeds IPv4)

export function isPublicIpAddress(address: string): boolean {
    const family = net.isIP(address);

    if(family === 4)
        return !blockedV4.check(address, 'ipv4');
    else if(family === 6)
        return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
    else
        return false;
}

//dns lookup which fails if the host resolves to any non public address. Used at connect time, so the checked address is the one connected to
function publicOnlyLookup(hostname: string, options: any, callback: any) {
    if(typeof options === 'function') {
        callback = options;
        options = {};
    } else if(typeof options === 'number') {
        options = {family: options};
    }

    dns.lookup(hostname, Object.assign({}, options, {all: true}), (err: any, addresses: any) => {
        if(err)
            return callback(err);

        const list:dns.LookupAddress[] = addresses;

        if(!list || list.length === 0 || list.some(entry => !isPublicIpAddress(entry.address)))
            return callback(new RequestNotAllowedError("host resolves to a non public address"));

        if(options && options.all)
            callback(null, list);
        else
            callback(null, list[0].address, list[0].family);
    });
}

const publicOnlyAgent = new https.Agent({ lookup: publicOnlyLookup });

function parsePublicHttpsUrl(input: any): URL {
    if(typeof input !== 'string' || input.length > 2048)
        throw new RequestNotAllowedError("invalid url");

    let url:URL;
    try {
        url = new URL(input);
    } catch(err) {
        throw new RequestNotAllowedError("invalid url");
    }

    if(url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
        throw new RequestNotAllowedError("only https urls on the default port are allowed");

    const host = url.hostname.replace(/^\[|\]$/g, '');

    //ip literals are not resolved via dns -> check them here
    if(net.isIP(host) && !isPublicIpAddress(host))
        throw new RequestNotAllowedError("host is a non public address");

    return url;
}

//fetches JSON from a caller supplied URL without allowing access to internal addresses (XSV-01)
const UNL_TEXT_FIELDS:string[] = ['public_key', 'manifest', 'blob', 'signature'];
const UNL_BLOB_FIELDS:string[] = ['blob', 'signature', 'manifest'];
const UNL_MAX_BLOBS = 100;

//returns only the fields of a UNL (validator list, version 1 and 2) with the expected types: public_key, manifest, blob, signature, version
//and blobs_v2 with blob, signature and manifest. Everything else of the loaded document is dropped
export function pickUnlFields(data: any): any {
    let unl:any = {};

    if(!data || typeof data !== 'object' || Array.isArray(data))
        return unl;

    for(let i = 0; i < UNL_TEXT_FIELDS.length; i++) {
        let value:any = getOwnValue(data, UNL_TEXT_FIELDS[i]);

        if(typeof value === 'string')
            unl[UNL_TEXT_FIELDS[i]] = value;
    }

    let version:any = getOwnValue(data, 'version');

    if(typeof version === 'number' && Number.isInteger(version))
        unl.version = version;

    let blobs:any = getOwnValue(data, 'blobs_v2');

    if(Array.isArray(blobs)) {
        unl.blobs_v2 = [];

        for(let i = 0; i < blobs.length && unl.blobs_v2.length < UNL_MAX_BLOBS; i++) {
            if(!blobs[i] || typeof blobs[i] !== 'object' || Array.isArray(blobs[i]))
                continue;

            let entry:any = {};

            for(let j = 0; j < UNL_BLOB_FIELDS.length; j++) {
                let value:any = getOwnValue(blobs[i], UNL_BLOB_FIELDS[j]);

                if(typeof value === 'string')
                    entry[UNL_BLOB_FIELDS[j]] = value;
            }

            unl.blobs_v2.push(entry);
        }
    }

    return unl;
}

export async function fetchPublicHttpsJson(input: any, timeoutMs: number = 5000, maxBytes: number = 1024*1024): Promise<any> {
    let current:any = input;

    //redirects are followed manually (max. 3) so every hop gets validated again
    for(let hop = 0; hop <= 3; hop++) {
        const url = parsePublicHttpsUrl(current);

        const response = await fetch.default(url.toString(), {agent: publicOnlyAgent, redirect: 'manual', timeout: timeoutMs, size: maxBytes, headers: {"Accept": "application/json"}});

        if(response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            if(!location)
                throw Object.assign(new Error("redirect without location"), {code: "REDIRECT_WITHOUT_LOCATION"});

            current = new URL(location, url).toString();
        } else if(response.ok) {
            return await response.json();
        } else {
            throw Object.assign(new Error("unexpected response status " + response.status), {code: "HTTP_STATUS_" + response.status});
        }
    }

    throw new RequestNotAllowedError("too many redirects");
}
