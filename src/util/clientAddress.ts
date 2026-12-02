import * as config from './config';
import { ClientInfo, getClientInfo } from './security';
import { createIpRangeMatcher } from './ipRanges';

const isCloudflareAddress = createIpRangeMatcher(config.CLOUDFLARE_IP_RANGES);

//address and country of the client of a request. This is the one place which decides them: for the key of the rate limits (and with it for the
//higher limits of the known address ranges) and for the address / country of the payer which are stored with a payment (see util/security.ts for the rules)
export function getRequestClient(req: any): ClientInfo {
    let peerAddress:any = null;

    if(req)
        peerAddress = req.socket ? req.socket.remoteAddress : (req.raw && req.raw.socket ? req.raw.socket.remoteAddress : req.ip);

    return getClientInfo(peerAddress, req ? req.headers : null, config.TRUSTED_PROXIES, isCloudflareAddress);
}
