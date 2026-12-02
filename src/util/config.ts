export const XUMM_API_URL = process.env.XUMM_API_URL || 'https://xumm.app/api/v1/platform/';
export const BITHOMP_API_TOKEN = process.env.BITHOMP_API_TOKEN;
export const TRANSACTION_EXECUTOR_API = process.env.TRANSACTION_EXECUTOR_API;
export const RESET_CACHE_TOKEN = process.env.RESET_CACHE_TOKEN;
export const SEVDESK_TOKEN = process.env.SEVDESK_TOKEN;
export const IMPORT_SEVDESK = process.env.IMPORT_SEVDESK;
export const VAT_RATES_KEY = process.env.VAT_RATES_KEY;
export const SERVER_PORT = process.env.SERVER_PORT || '4001';
//origin whose Xumm app is used for the startup ping (must exist in the AllowedOrigins collection)
export const PING_ORIGIN = process.env.PING_ORIGIN || 'http://localhost:4200';
export const FASTIFY_LOG_FILE = process.env.FASTIFY_LOG_FILE || '/home/ubuntu/fastify-logs/fastify.log';
//security (XSV-03): attaching a stored push token by a caller supplied XRPL account is disabled by default. Set to "true" to restore the old behaviour.
export const ALLOW_PUSH_BY_XRPL_ACCOUNT = process.env.ALLOW_PUSH_BY_XRPL_ACCOUNT === "true";
//shared key for the transaction executor API. When set it is sent as header 'x-executor-key' with every call to the executor
export const EXECUTOR_API_KEY = process.env.EXECUTOR_API_KEY;

//returns a list of configuration errors. The server does not start when this list is not empty
export function validateConfig(): string[] {
    let errors:string[] = [];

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

    return warnings;
}
