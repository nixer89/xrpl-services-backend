import * as net from 'net';
import * as fetch from 'node-fetch';
import { errorCode } from './logging';

//the call to the siteverify API of Cloudflare Turnstile (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
//The answer is evaluated by evaluateTurnstileAnswer in util/session.ts

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
//no answer within this time: the token counts as not verified
export const TURNSTILE_TIMEOUT_MS = 3000;

export interface TurnstileVerification {
    //the JSON answer of Cloudflare. null if there is no usable answer (not reachable, timeout, no JSON)
    answer: any,
    //why there is no answer. Never contains the secret key or the token
    problem?: string
}

//asks Cloudflare if the token of a widget is valid. Never throws. The secret key and the token are not written to the log
export async function verifyTurnstileToken(secret: string, token: string, clientAddress?: string): Promise<TurnstileVerification> {
    try {
        let body:any = {secret: secret, response: token};

        if(typeof clientAddress === 'string' && net.isIP(clientAddress) !== 0)
            body.remoteip = clientAddress;

        const response:fetch.Response = await fetch.default(TURNSTILE_VERIFY_URL, {
            method: 'POST',
            headers: {"content-type": "application/json"},
            body: JSON.stringify(body),
            timeout: TURNSTILE_TIMEOUT_MS,
            redirect: 'error',
            size: 16384
        });

        if(!response || !response.ok)
            return {answer: null, problem: "http status " + (response ? response.status : "unknown")};

        const answer:any = await response.json();

        if(!answer || typeof answer !== 'object' || Array.isArray(answer))
            return {answer: null, problem: "answer is not a JSON object"};

        return {answer: answer};
    } catch(err) {
        //only the code of the error: its message can contain parts of the request
        return {answer: null, problem: "request failed: " + errorCode(err)};
    }
}
