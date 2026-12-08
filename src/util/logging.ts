//helpers for log lines

//removes line breaks / control characters and limits the length. Used for every value in a log line which a client can influence,
//so one request can only ever write one log line
export function clean(value: any, maxLength?: number): string {
    let text:string;

    try {
        text = typeof value === 'string' ? value : (value instanceof Error ? value.message : JSON.stringify(value));
    } catch(err) {
        text = "[not printable]";
    }

    if(typeof text !== 'string')
        text = text + "";

    text = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');

    let limit:number = maxLength && maxLength > 0 ? maxLength : 300;

    return text.length > limit ? text.substring(0, limit) + "..." : text;
}

//something a human has to look at. All these lines start with 'ALERT: ' so they can be found (and monitored) in the log
export function alertLog(message: string): void {
    console.log("ALERT: " + clean(message, 1500));
}

//limits how often the same thing is reported: shouldAlert(key) is true once per key and interval. The number of remembered keys is limited
export class AlertThrottle {
    private last:Map<string, number> = new Map();

    constructor(private intervalMs: number, private maxKeys: number = 1000) {}

    shouldAlert(key: any, now?: number): boolean {
        const time:number = typeof now === 'number' ? now : Date.now();
        const name:string = String(key);
        const before:number = this.last.get(name);

        if(before !== undefined && time - before < this.intervalMs)
            return false;

        if(before === undefined && this.last.size >= this.maxKeys) {
            this.last.forEach((value, entry) => {
                if(time - value >= this.intervalMs)
                    this.last.delete(entry);
            });

            //still full: start again
            if(this.last.size >= this.maxKeys)
                this.last.clear();
        }

        this.last.set(name, time);
        return true;
    }
}

//a short code for an error, for log lines where the message of the error must not be written
//(the message of a failed request contains the requested url, which can come from a client)
export function errorCode(err: any): string {
    let code:any = err ? (err.code || err.type || err.name) : null;

    if(typeof code !== 'string' && typeof code !== 'number')
        return "unknown";

    code = String(code).replace(/[^A-Za-z0-9_.-]/g, '_');

    return code.length > 0 ? code.substring(0, 40) : "unknown";
}

//names of fields which are never written to the log: Xumm user tokens, session ids, signed transaction blobs, api keys / secrets and other credentials
const REDACTED_FIELDS:string[] = ['session', 'usertoken', 'issuedusertoken', 'token', 'ott', 'jwt', 'authorization', 'cookie', 'setcookie', 'xapikey', 'xapisecret', 'xexecutorkey', 'xresettoken',
                                  'apikey', 'secret', 'password', 'passwd', 'seed', 'familyseed', 'mnemonic', 'privatekey', 'hex', 'txblob', 'signedblob', 'signedtxblob', 'ip'];
const REDACTED_FIELD_ENDINGS:string[] = ['token', 'secret', 'password', 'apikey'];

function isRedactedField(name: string): boolean {
    let normalized:string = name.toLowerCase().replace(/[-_]/g, '');

    return REDACTED_FIELDS.includes(normalized) || REDACTED_FIELD_ENDINGS.some(ending => normalized.endsWith(ending));
}

//returns a copy of the value for the log: the values of the fields above are replaced (on every level), everything else is kept.
//The value itself is not changed
export function redact(value: any): any {
    return redactValue(value, 0, new WeakSet());
}

function redactValue(value: any, depth: number, seen: WeakSet<object>): any {
    if(value == null || typeof value !== 'object')
        return typeof value === 'function' ? undefined : value;

    if(seen.has(value))
        return "[circular]";

    if(depth >= 8)
        return "[...]";

    seen.add(value);

    if(Array.isArray(value))
        return value.slice(0, 50).map(entry => redactValue(entry, depth + 1, seen));

    if(value instanceof Date)
        return value.toISOString();

    let copy:any = {};

    for(let key of Object.keys(value)) {
        if(isRedactedField(key))
            copy[key] = value[key] == null ? value[key] : "[redacted]";
        else
            copy[key] = redactValue(value[key], depth + 1, seen);
    }

    return copy;
}

//one log line for an object (e.g. the answer of an API): redacted, without line breaks and with a limited length
export function redactedLog(value: any, maxLength?: number): string {
    let parsed:any = value;

    //the text of a response can be JSON
    if(typeof value === 'string') {
        try {
            parsed = JSON.parse(value);
        } catch(err) {
            parsed = value;
        }
    }

    return clean(redact(parsed), maxLength);
}
