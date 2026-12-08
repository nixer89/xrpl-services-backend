import * as net from 'net';
import { CLOUDFLARE_IP_RANGES_DEFAULT, parseIpRange } from './ipRanges';
import { EnforcementMode, isTurnstileTestSecret, parseEnforcementMode } from './session';

export const XUMM_API_URL = process.env.XUMM_API_URL || 'https://xumm.app/api/v1/platform/';
export const BITHOMP_API_TOKEN = process.env.BITHOMP_API_TOKEN;
export const TRANSACTION_EXECUTOR_API = process.env.TRANSACTION_EXECUTOR_API;
export const RESET_CACHE_TOKEN = process.env.RESET_CACHE_TOKEN;
export const SEVDESK_TOKEN = process.env.SEVDESK_TOKEN;
export const IMPORT_SEVDESK = process.env.IMPORT_SEVDESK;
export const VAT_RATES_KEY = process.env.VAT_RATES_KEY;
export const SERVER_PORT = process.env.SERVER_PORT || '4401';
//address the server listens on. Not set: 0.0.0.0 (all addresses of this machine, as before).
//Recommended when the reverse proxy runs on the same host: SERVER_HOST=127.0.0.1, so only this machine can connect.
//Changing the address needs a full stop and start of all workers of the process manager: a rolling reload does not work,
//because a new worker can not listen on the new address while an old worker still holds the port (EADDRINUSE)
export const SERVER_HOST = (process.env.SERVER_HOST || '0.0.0.0').trim();

//database and redis host (used when MONGO_URL / REDIS_URL are not set)
export const DB_IP = process.env.DB_IP || '127.0.0.1';
//full MongoDB connection string (e.g. mongodb://user:password@host:27017/?authSource=admin&tls=true). Wins over DB_IP.
//Not set: 'mongodb://<DB_IP>:27017'
export const MONGO_URL = process.env.MONGO_URL || ('mongodb://' + DB_IP + ':27017');
//redis: REDIS_URL (redis:// or rediss://, incl. password) wins over DB_IP + REDIS_PASSWORD. Nothing set: DB_IP, port 6379, no password
export const REDIS_URL = process.env.REDIS_URL;
export const REDIS_PASSWORD = process.env.REDIS_PASSWORD;
//origin whose Xumm app is used for the startup ping (must exist in the AllowedOrigins collection)
export const PING_ORIGIN = process.env.PING_ORIGIN || 'http://localhost:4211';
export const FASTIFY_LOG_FILE = process.env.FASTIFY_LOG_FILE || '/home/ubuntu/fastify-logs/fastify.log';
//security (XSV-03): attaching a stored push token by a caller supplied XRPL account is disabled by default. Set to "true" to restore the old behaviour.
export const ALLOW_PUSH_BY_XRPL_ACCOUNT = process.env.ALLOW_PUSH_BY_XRPL_ACCOUNT === "true";
//shared key for the transaction executor API. When set it is sent as header 'x-executor-key' with every call to the executor
export const EXECUTOR_API_KEY = process.env.EXECUTOR_API_KEY;

//ledger nodes (comma separated websocket urls), the first one is used and the next one after connection problems.
//Only TLS endpoints (wss://) are accepted: the server does not start with another value.
export const XAHAU_NODES_MAINNET = nodeList('XAHAU_NODES_MAINNET', ['wss://xahau.network']);
export const XAHAU_NODES_TESTNET = nodeList('XAHAU_NODES_TESTNET', ['wss://xahau-test.net']);

//escrow auto release service
//origins (comma separated) of the applications which offer the service. They are resolved to their applications via the AllowedOrigins collection.
//Not set: the built in list. Set to an empty value: no application can register an escrow.
export const ESCROW_SERVICE_ORIGINS = splitList(process.env.ESCROW_SERVICE_ORIGINS !== undefined ? process.env.ESCROW_SERVICE_ORIGINS
    : 'https://xahau.services,https://escrowcreate-xapp.xrpl.services,https://escrowcreate-test-xapp.xrpl.services');
//price of the service in drops. The fee payment has to have exactly this amount (it has to match the 'fixAmount' of the applications above)
export const ESCROW_SERVICE_PRICE_DROPS = (process.env.ESCROW_SERVICE_PRICE_DROPS || '2000000').trim();

//payment checks ('check/payment*', 'check/timed/payment*', 'check/signinToValidatePayment'): set to "true" to confirm a payment only if it went to a destination account
//which is configured for the application and has a fix amount of the application (if there are any). Not set: the payment is compared with the values of its own payload.
//The amount: if a fix amount is configured for the referer of the check (query parameter 'referer' on the '.../referer/...' routes, otherwise the Referer header;
//looked up as full referer, '<origin>/*', '*'), the payment has to have exactly that amount. Otherwise it has to have one of the fix amounts of the application.
//Before this is switched on: a frontend which uses these checks for payments to other accounts has to use 'xrpl/validatetx' instead.
export const ENFORCE_CONFIGURED_PAYMENT_DESTINATION = process.env.ENFORCE_CONFIGURED_PAYMENT_DESTINATION === "true";

//origins of the AllowedOrigins collection which do not start with 'https://' (e.g. 'http://localhost:4200' of a development setup):
//set to "true" to ignore them for requests from browsers (origin check and CORS). Not set: they are accepted as before.
//HTTP_ORIGIN_EXCEPTIONS: origins (comma separated) which stay accepted when REQUIRE_HTTPS_ORIGINS is set
export const REQUIRE_HTTPS_ORIGINS = process.env.REQUIRE_HTTPS_ORIGINS === "true";
export const HTTP_ORIGIN_EXCEPTIONS = splitList(process.env.HTTP_ORIGIN_EXCEPTIONS);

//client address (key of the rate limits, address / country of a payer), see getClientInfo in util/security.ts:
//TRUSTED_PROXIES: addresses (comma separated) of reverse proxies which tell the address that connected to them in 'x-real-ip'. Loopback is always trusted.
//The reverse proxy has to set that header itself for every request (nginx: proxy_set_header X-Real-IP $remote_addr)
export const TRUSTED_PROXIES = splitList(process.env.TRUSTED_PROXIES);
//CLOUDFLARE_IP_RANGES: address ranges (comma separated, CIDR notation) of Cloudflare. 'cf-connecting-ip' and 'cf-ipcountry' are only used for requests
//which reached the reverse proxy from one of these ranges. Not set: the ranges which Cloudflare publishes (list in util/ipRanges.ts).
//Set to an empty value: these two headers are never used
export const CLOUDFLARE_IP_RANGES = process.env.CLOUDFLARE_IP_RANGES !== undefined ? splitList(process.env.CLOUDFLARE_IP_RANGES) : CLOUDFLARE_IP_RANGES_DEFAULT;

//rate limits: requests per minute and client address. All routes without an own limit share RATE_LIMIT_GLOBAL_MAX, every route with an own limit has an own counter
export const RATE_LIMIT_NAMESPACE = process.env.RATE_LIMIT_NAMESPACE || 'xahau-services-backend-rl-';
export const RATE_LIMIT_GLOBAL_MAX = rateLimitSetting('RATE_LIMIT_GLOBAL_MAX', 1200);
//payload creation ('platform/payload') and sessions for websites ('session'), each with an own counter. Three times this value for the known address ranges in api.ts
export const RATE_LIMIT_PAYLOAD_CREATE_MAX = rateLimitSetting('RATE_LIMIT_PAYLOAD_CREATE_MAX', 30);
//payload read / cancel by id
export const RATE_LIMIT_PAYLOAD_READ_MAX = rateLimitSetting('RATE_LIMIT_PAYLOAD_READ_MAX', 300);
//'check/*', 'xrpl/validatetx', 'escrow/*', 'escrows', 'statistics/escrows/*'
export const RATE_LIMIT_CHECK_MAX = rateLimitSetting('RATE_LIMIT_CHECK_MAX', 300);
//'platform/xapp/ott/*'
export const RATE_LIMIT_XAPP_MAX = rateLimitSetting('RATE_LIMIT_XAPP_MAX', 30);
export const RATE_LIMIT_SEVDESK_MAX = rateLimitSetting('RATE_LIMIT_SEVDESK_MAX', 300);
export const RATE_LIMIT_UNLCHECKER_MAX = rateLimitSetting('RATE_LIMIT_UNLCHECKER_MAX', 10);
export const RATE_LIMIT_TRUSTLINES_MAX = rateLimitSetting('RATE_LIMIT_TRUSTLINES_MAX', 30);
//'POST /api/resetCache' and 'POST /api/resetOrigins' (token in the header 'x-reset-token')
export const RATE_LIMIT_RESET_MAX = rateLimitSetting('RATE_LIMIT_RESET_MAX', 5);
//webhooks are sent by the servers of Xumm (and forwarded between the backends), so many of them come from the same address
export const RATE_LIMIT_WEBHOOK_MAX = rateLimitSetting('RATE_LIMIT_WEBHOOK_MAX', 6000);

//sessions for creating sign requests (rules: util/session.ts). The 'Origin' header of a request only says which application is meant, the permission comes
//from a session: a website gets one for a Cloudflare Turnstile token ('POST /api/v1/session'), an xApp for the one time token of Xaman ('platform/xapp/ott/*').
//SESSION_ENFORCEMENT:
// - 'off' (default): sessions are issued, nothing is checked
// - 'log': requests are served as before. Every request which 'enforce' would refuse writes one log line ('SESSION CHECK: ...')
// - 'enforce': a sign request needs a session. An application can only use the options 'isRawTrx' / 'issuing' and the transaction types
//   which are set for it in the AllowedOrigins collection (allowRawTrx, allowIssuing, allowedTransactionTypes). An instruction text
//   (custom_meta.instruction) which is longer than 280 characters or contains a link is refused
export const SESSION_ENFORCEMENT:EnforcementMode = parseEnforcementMode(process.env.SESSION_ENFORCEMENT) || 'off';
//secret key of the Turnstile widget (Cloudflare dashboard). Not set: no session is issued for websites. The value is never written to the log
export const TURNSTILE_SECRET_KEY = (process.env.TURNSTILE_SECRET_KEY || '').trim();
//development only: set to "true" to use one of the test secret keys which Cloudflare publishes (they accept a dummy token which everybody knows,
//and the host of the token is not compared). Without it the server does not start with such a key
export const TURNSTILE_ALLOW_TEST_KEYS = process.env.TURNSTILE_ALLOW_TEST_KEYS === "true";
//lifetime of a session in seconds, and the number of sign requests of one session (website / xApp).
//The XRPL and the Xahau instance share the sessions (same redis): use the same values on both
export const SESSION_TTL_SECONDS = rateLimitSetting('SESSION_TTL_SECONDS', 1800);
export const SESSION_MAX_PAYLOADS_WEB = rateLimitSetting('SESSION_MAX_PAYLOADS_WEB', 20);
export const SESSION_MAX_PAYLOADS_XAPP = rateLimitSetting('SESSION_MAX_PAYLOADS_XAPP', 100);
//refused requests are written to the log ('SESSION CHECK: refused ...'). One ALERT line is written when more than REFUSAL_ALERT_THRESHOLD
//of them were refused within REFUSAL_ALERT_WINDOW_SECONDS
export const REFUSAL_ALERT_THRESHOLD = rateLimitSetting('REFUSAL_ALERT_THRESHOLD', 50);
export const REFUSAL_ALERT_WINDOW_SECONDS = rateLimitSetting('REFUSAL_ALERT_WINDOW_SECONDS', 600);

const SESSION_NUMBER_SETTINGS:string[] = ['SESSION_TTL_SECONDS', 'SESSION_MAX_PAYLOADS_WEB', 'SESSION_MAX_PAYLOADS_XAPP', 'REFUSAL_ALERT_THRESHOLD', 'REFUSAL_ALERT_WINDOW_SECONDS'];

//a positive whole number from the environment (used for the rate limits and for the session settings)
function rateLimitSetting(name: string, fallback: number): number {
    let value:string = process.env[name];

    if(value == null || value.trim().length == 0)
        return fallback;

    //an invalid value is reported by validateConfig()
    return /^[1-9][0-9]{0,8}$/.test(value.trim()) ? parseInt(value.trim(), 10) : fallback;
}

const RATE_LIMIT_SETTINGS:string[] = ['RATE_LIMIT_GLOBAL_MAX', 'RATE_LIMIT_PAYLOAD_CREATE_MAX', 'RATE_LIMIT_PAYLOAD_READ_MAX', 'RATE_LIMIT_CHECK_MAX', 'RATE_LIMIT_XAPP_MAX',
                                      'RATE_LIMIT_SEVDESK_MAX', 'RATE_LIMIT_UNLCHECKER_MAX', 'RATE_LIMIT_TRUSTLINES_MAX', 'RATE_LIMIT_WEBHOOK_MAX', 'RATE_LIMIT_RESET_MAX'];

const NODE_SETTINGS:string[] = ['XAHAU_NODES_MAINNET', 'XAHAU_NODES_TESTNET'];

function isWssUrl(value: string): boolean {
    try {
        let url:URL = new URL(value);

        return value.startsWith('wss://') && url.protocol === 'wss:' && url.hostname.length > 0 && url.username.length == 0 && url.password.length == 0;
    } catch(err) {
        return false;
    }
}

//the wss:// urls of the setting, without duplicates. Not set (or nothing usable in it): the built in list.
//Values which are not accepted are reported by validateConfig() and never used
function nodeList(name: string, fallback: string[]): string[] {
    let nodes:string[] = [];
    let entries:string[] = splitList(process.env[name]);

    for(let i = 0; i < entries.length; i++) {
        if(isWssUrl(entries[i]) && !nodes.includes(entries[i]))
            nodes.push(entries[i]);
    }

    return nodes.length > 0 ? nodes : fallback;
}

function splitList(value: string): string[] {
    if(!value || typeof value !== 'string')
        return [];

    return value.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0);
}

function isLoopbackHost(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

function isOrigin(value: string): boolean {
    try {
        return new URL(value).origin === value;
    } catch(err) {
        return false;
    }
}

//returns a list of configuration errors. The server does not start when this list is not empty
export function validateConfig(): string[] {
    let errors:string[] = [];

    for(let i = 0; i < ESCROW_SERVICE_ORIGINS.length; i++) {
        if(!isOrigin(ESCROW_SERVICE_ORIGINS[i]))
            errors.push("ESCROW_SERVICE_ORIGINS: '" + ESCROW_SERVICE_ORIGINS[i] + "' is not an origin (expected format: https://example.com)");
    }

    for(let i = 0; i < NODE_SETTINGS.length; i++) {
        let value:string = process.env[NODE_SETTINGS[i]];

        if(value == null)
            continue;

        let entries:string[] = splitList(value);

        if(entries.length == 0)
            errors.push(NODE_SETTINGS[i] + " is set but empty (expected format: wss://node1.example.com,wss://node2.example.com)");

        for(let j = 0; j < entries.length; j++) {
            if(!isWssUrl(entries[j]))
                errors.push(NODE_SETTINGS[i] + ": '" + entries[j].substring(0, 100) + "' is not accepted. Only TLS endpoints (wss://) can be used");
        }
    }

    for(let i = 0; i < HTTP_ORIGIN_EXCEPTIONS.length; i++) {
        if(!isOrigin(HTTP_ORIGIN_EXCEPTIONS[i]))
            errors.push("HTTP_ORIGIN_EXCEPTIONS: '" + HTTP_ORIGIN_EXCEPTIONS[i] + "' is not an origin (expected format: http://example.com)");
    }

    if(!/^[1-9][0-9]*$/.test(ESCROW_SERVICE_PRICE_DROPS))
        errors.push("ESCROW_SERVICE_PRICE_DROPS has to be a positive whole number of drops");

    for(let i = 0; i < TRUSTED_PROXIES.length; i++) {
        if(net.isIP(TRUSTED_PROXIES[i]) === 0)
            errors.push("TRUSTED_PROXIES: '" + TRUSTED_PROXIES[i] + "' is not an ip address");
    }

    for(let i = 0; i < CLOUDFLARE_IP_RANGES.length; i++) {
        if(!parseIpRange(CLOUDFLARE_IP_RANGES[i]))
            errors.push("CLOUDFLARE_IP_RANGES: '" + CLOUDFLARE_IP_RANGES[i] + "' is not an address range (expected format: 203.0.113.0/24 or 2001:db8::/32)");
    }

    for(let i = 0; i < RATE_LIMIT_SETTINGS.length; i++) {
        let value:string = process.env[RATE_LIMIT_SETTINGS[i]];

        if(value != null && value.trim().length > 0 && !/^[1-9][0-9]{0,8}$/.test(value.trim()))
            errors.push(RATE_LIMIT_SETTINGS[i] + " has to be a positive whole number (requests per minute)");
    }

    for(let i = 0; i < SESSION_NUMBER_SETTINGS.length; i++) {
        let value:string = process.env[SESSION_NUMBER_SETTINGS[i]];

        if(value != null && value.trim().length > 0 && !/^[1-9][0-9]{0,8}$/.test(value.trim()))
            errors.push(SESSION_NUMBER_SETTINGS[i] + " has to be a positive whole number");
    }

    if(parseEnforcementMode(process.env.SESSION_ENFORCEMENT) == null)
        errors.push("SESSION_ENFORCEMENT has to be 'off', 'log' or 'enforce'");

    //the value of the key is never printed
    if(TURNSTILE_SECRET_KEY && !/^[\x21-\x7e]+$/.test(TURNSTILE_SECRET_KEY))
        errors.push("TURNSTILE_SECRET_KEY contains characters which can not be part of a secret key (use the key as it is shown in the Cloudflare dashboard)");

    if(isTurnstileTestSecret(TURNSTILE_SECRET_KEY) && !TURNSTILE_ALLOW_TEST_KEYS)
        errors.push("TURNSTILE_SECRET_KEY is one of the published test keys of Cloudflare: they accept a dummy token which everybody knows. Use the secret key of the widget (development only: TURNSTILE_ALLOW_TEST_KEYS=true)");

    if(!/^[A-Za-z0-9_:.-]{1,64}$/.test(RATE_LIMIT_NAMESPACE))
        errors.push("RATE_LIMIT_NAMESPACE can only contain letters, numbers and the characters _ : . -");

    if(net.isIP(SERVER_HOST) === 0 && SERVER_HOST !== 'localhost')
        errors.push("SERVER_HOST has to be an ip address (default: 0.0.0.0, recommended behind a reverse proxy on the same host: 127.0.0.1)");

    //the values of these two are never printed: they can contain credentials
    if(process.env.MONGO_URL && !/^mongodb(\+srv)?:\/\/[^\s]+$/.test(process.env.MONGO_URL))
        errors.push("MONGO_URL has to be a MongoDB connection string (mongodb://... or mongodb+srv://...)");

    if(REDIS_URL && !/^rediss?:\/\/[^\s]+$/.test(REDIS_URL))
        errors.push("REDIS_URL has to be a redis url (redis://... or rediss://...)");

    //the key is sent as a http header, so only visible ASCII characters can be used
    if(EXECUTOR_API_KEY && !/^[\x21-\x7e]+$/.test(EXECUTOR_API_KEY))
        errors.push("EXECUTOR_API_KEY contains characters which can not be sent in a http header (use visible ASCII characters without spaces)");

    return errors;
}

//warnings which do not stop the server
export function configWarnings(): string[] {
    let warnings:string[] = [];

    if(!EXECUTOR_API_KEY)
        warnings.push("EXECUTOR_API_KEY is not set: calls to the transaction executor are sent WITHOUT the 'x-executor-key' header. Set it to the same value as on the executor");
    else if(EXECUTOR_API_KEY.length < 32)
        warnings.push("EXECUTOR_API_KEY is shorter than 32 characters: the transaction executor only accepts keys with at least 32 characters");

    if(!process.env.MONGO_URL && !isLoopbackHost(DB_IP))
        warnings.push("MongoDB at " + DB_IP + " is used WITHOUT credentials and WITHOUT tls. Set MONGO_URL with credentials (mongodb://user:password@host:27017/?authSource=admin&tls=true)");

    if(!REDIS_URL && !REDIS_PASSWORD && !isLoopbackHost(DB_IP))
        warnings.push("Redis at " + DB_IP + " is used WITHOUT password. Set REDIS_URL or REDIS_PASSWORD");

    if(!isLoopbackHost(SERVER_HOST))
        warnings.push("SERVER_HOST is " + SERVER_HOST + ": the server accepts connections from other machines. Make sure only the reverse proxy can reach port " + SERVER_PORT
            + ". Recommended with a reverse proxy on the same host: SERVER_HOST=127.0.0.1 (needs a full stop and start of all workers, not a rolling reload)");

    if(CLOUDFLARE_IP_RANGES.length == 0)
        warnings.push("CLOUDFLARE_IP_RANGES is empty: the headers 'cf-connecting-ip' and 'cf-ipcountry' are never used. The client address is the one the reverse proxy tells in 'x-real-ip'");

    if(SESSION_ENFORCEMENT === 'enforce' && !TURNSTILE_SECRET_KEY)
        warnings.push("SESSION_ENFORCEMENT is 'enforce' and TURNSTILE_SECRET_KEY is not set: websites can NOT get a session, all their sign requests are refused");

    if(TURNSTILE_ALLOW_TEST_KEYS)
        warnings.push("TURNSTILE_ALLOW_TEST_KEYS is set: the test secret keys of Cloudflare are accepted. This is a development setting, do not use it on a production server");

    if(ESCROW_SERVICE_ORIGINS.length == 0)
        warnings.push("ESCROW_SERVICE_ORIGINS is empty: no application can register an escrow for the auto release service");

    return warnings;
}
