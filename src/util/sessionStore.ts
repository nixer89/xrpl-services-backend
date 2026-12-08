import { alertLog } from './logging';
import { RefusalInfo, SessionRecord, SessionStore, passesRefusalThreshold, refusalLogLine, sessionFromFields, sessionKey, sessionToFields } from './session';

//the sessions in redis (rules: util/session.ts). A session is one hash with an expiry, its key is made of a hash of the session id.
//Every command has a time limit: if redis does not answer, the caller gets an error and nothing is assumed about the session

const STORE_TIMEOUT_MS = 2000;

function withTimeout<T>(command: Promise<T>): Promise<T> {
    let timer:any;

    const timeout:Promise<T> = new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("redis did not answer in time")), STORE_TIMEOUT_MS);
    });

    return Promise.race([command, timeout]).finally(() => clearTimeout(timer));
}

//stores a new session. Throws if it could not be stored
export async function saveSession(redis: any, sessionId: string, record: SessionRecord, ttlSeconds: number): Promise<void> {
    const key:string = sessionKey(sessionId);
    const results:any[] = await withTimeout(redis.multi().hset(key, sessionToFields(record)).expire(key, ttlSeconds).exec());

    //one entry [error, result] per command
    if(!Array.isArray(results) || results.length != 2 || results.some(result => !Array.isArray(result) || result[0]))
        throw new Error("session could not be stored");
}

//counts a sign request of a session which still exists. One step for redis, so two requests at the same time never get the same number
//and a session which expired in between is not created again
const COUNT_SIGN_REQUEST_SCRIPT = "if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end return redis.call('HINCRBY', KEYS[1], 'count', 1)";

export function createSessionStore(redis: any): SessionStore {
    return {
        load: async (sessionId: string) => sessionFromFields(await withTimeout(redis.hgetall(sessionKey(sessionId)))),
        countSignRequest: async (sessionId: string) => Number(await withTimeout(redis.eval(COUNT_SIGN_REQUEST_SCRIPT, 1, sessionKey(sessionId))))
    };
}

//refused requests (BE-14)

export interface RefusalSettings {
    //redis key of the counter (one per instance)
    counterKey: string,
    //one ALERT line when more than 'threshold' requests were refused within 'windowSeconds'
    threshold: number,
    windowSeconds: number
}

//counter with a fixed window: the first refusal starts the window
const COUNT_REFUSAL_SCRIPT = "local count = redis.call('INCR', KEYS[1]) if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return count";

//the one place which writes refused requests to the log: route, origin, reason and client address, one line per request.
//Also used for requests which are only reported (mode 'log'): they are written, but not counted.
//Refusals are counted in redis, one ALERT line is written when they pass the threshold. Never throws and does not let the request wait
export function reportRefusal(redis: any, settings: RefusalSettings, info: RefusalInfo): void {
    try {
        console.log(refusalLogLine(info));

        if(!info.refused)
            return;

        withTimeout(redis.eval(COUNT_REFUSAL_SCRIPT, 1, settings.counterKey, settings.windowSeconds)).then(count => {
            if(passesRefusalThreshold(Number(count), settings.threshold))
                alertLog("more than " + settings.threshold + " requests were refused within " + settings.windowSeconds + " seconds (sessions / rules for sign requests). See the 'SESSION CHECK' lines of the log");
        }).catch(err => {
            //the refusal itself is in the log. Without redis it is just not counted
        });
    } catch(err) {
        //logging must never break the response
    }
}
