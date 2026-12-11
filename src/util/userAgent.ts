import DeviceDetector = require("device-detector-js");

//the device type of a 'User-Agent' header: desktop or not. Decides whether the return URL of an application is set for the web or for the app.
//The library runs many regular expressions synchronously, and some of them get very slow on long input (seconds to minutes for a few thousand
//characters). So a value longer than MAX_USER_AGENT_LENGTH is not parsed at all: real browsers send far less (99 % up to 256 characters).

export const MAX_USER_AGENT_LENGTH = 400;

//number of results which are kept, so a value which was seen before is not parsed again
const CACHE_SIZE = 500;

const deviceDetector = new DeviceDetector();

//header value -> result. Insertion order: the first entry is the oldest
const cache = new Map<string, boolean | undefined>();

//true: desktop, false: another device type (smartphone, tablet, ...), undefined: not known (no value, too long, no device type found or the library failed)
export function isDesktopUserAgent(userAgent: unknown): boolean | undefined {
    if(typeof userAgent !== 'string' || userAgent.length == 0)
        return undefined;

    if(userAgent.length > MAX_USER_AGENT_LENGTH) {
        //never the value itself
        console.log("user agent not parsed, length " + userAgent.length);
        return undefined;
    }

    if(cache.has(userAgent))
        return cache.get(userAgent);

    let result:boolean | undefined = undefined;

    try {
        const parsed:any = deviceDetector.parse(userAgent);

        if(parsed && parsed.device && typeof parsed.device.type === 'string' && parsed.device.type.length > 0)
            result = parsed.device.type === 'desktop';
    } catch(err) {
        result = undefined;
    }

    if(cache.size >= CACHE_SIZE)
        cache.delete(cache.keys().next().value);

    cache.set(userAgent, result);

    return result;
}
