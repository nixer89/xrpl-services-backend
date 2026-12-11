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
