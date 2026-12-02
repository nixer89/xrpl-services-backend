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
