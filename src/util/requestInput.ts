//checks of values a caller sends with a sign request ('POST /api/v1/platform/payload'). No database, no network

//a referer is stored with every sign request (TmpInfoTable). Real ones are far shorter (the longest of 100,000 stored ones: 45 characters)
export const MAX_REFERER_LENGTH = 300;

//the 'Referer' header without its query string. undefined: not sent, not a string, or longer than MAX_REFERER_LENGTH.
//A header which is too long is treated as not sent (browsers set it themselves, so the request is not refused for it)
export function refererFromHeader(header: unknown): string {
    if(typeof header !== 'string' || header.length == 0)
        return undefined;

    const withoutQuery:string = header.includes('?') ? header.substring(0, header.indexOf('?')) : header;

    return withoutQuery.length > 0 && withoutQuery.length <= MAX_REFERER_LENGTH ? withoutQuery : undefined;
}

//true: 'options.referer' of the request is longer than MAX_REFERER_LENGTH (the request is refused)
export function isRefererOptionTooLong(options: any): boolean {
    return options != null && typeof options === 'object' && typeof options.referer === 'string' && options.referer.length > MAX_REFERER_LENGTH;
}

function isPlainObject(value: unknown): boolean {
    return value != null && typeof value === 'object' && !Array.isArray(value);
}

function has(value: any, field: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, field);
}

//the payload of a sign request has to carry its transaction as 'txjson' with a transaction type: every check of the server
//(forced destination and amount, address and country of the payer, permissions of the application) reads 'txjson'.
//null: accepted. Otherwise the reason (fixed text, no value of the request)
export function payloadShapeProblem(payload: unknown): string {
    if(!isPlainObject(payload))
        return "payload is not an object";

    const body:any = payload;

    if(has(body, 'txblob'))
        return "txblob is not accepted, use txjson";

    if(!isPlainObject(body.txjson))
        return "txjson is not an object";

    if(typeof body.txjson.TransactionType !== 'string' || body.txjson.TransactionType.length == 0)
        return "txjson.TransactionType is missing";

    if(has(body, 'options') && !isPlainObject(body.options))
        return "options is not an object";

    if(has(body, 'custom_meta')) {
        if(!isPlainObject(body.custom_meta))
            return "custom_meta is not an object";

        if(has(body.custom_meta, 'blob') && !isPlainObject(body.custom_meta.blob))
            return "custom_meta.blob is not an object";
    }

    return null;
}
