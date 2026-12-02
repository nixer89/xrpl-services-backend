import { getValueForReferer } from './security';

//rules for the escrow auto release service. No database / network access in here: everything from outside is passed in

export interface EscrowReference {
    account: string,
    sequence: number,
    testnet: boolean
}

//stored binding of one fee payment to one escrow
export interface EscrowPaymentClaim {
    network: string,
    txid: string,
    account: string,
    sequence: number,
    testnet: boolean,
    //set when the escrow of this payment was registered with the executor
    registered?: any
}

function ownValues(map: any): any[] {
    return map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map).map(key => map[key]) : [];
}

//compares a configured amount (drops, or an object with currency, issuer and value) with the Amount of a payment request
function isSameAmount(configured: any, requestAmount: any): boolean {
    return (configured && typeof configured === 'object')
        ? (requestAmount && typeof requestAmount === 'object' && configured.currency === requestAmount.currency && configured.issuer === requestAmount.issuer && String(configured.value) === String(requestAmount.value))
        : (configured != null && typeof requestAmount === 'string' && String(configured) === requestAmount);
}

//checks a payment request (request_json of a payload) against the destination accounts / fix amounts which are configured on the server for the application.
//failClosed = true: an application without configured destination or without configured amount never matches.
//failClosed = false: only the configured parts are checked.
export function matchesConfiguredPayment(request: any, originProperties: any, failClosed: boolean): boolean {
    if(!request || typeof request !== 'object')
        return false;

    const destinations:any[] = ownValues(originProperties ? originProperties.destinationAccount : null);
    const amounts:any[] = ownValues(originProperties ? originProperties.fixAmount : null);

    if(failClosed && (destinations.length == 0 || amounts.length == 0))
        return false;

    if(destinations.length > 0 && !destinations.some(destination => destination && typeof destination === 'object'
            && typeof destination.account === 'string' && destination.account.length > 0 && destination.account === request.Destination
            && (!(destination.tag && Number.isInteger(destination.tag)) || Number(request.DestinationTag) === destination.tag)))
        return false;

    if(amounts.length > 0 && !amounts.some(amount => isSameAmount(amount, request.Amount)))
        return false;

    return true;
}

//matchesConfiguredPayment (failClosed = false) for a check which is made for a page (referer) of the application.
//If an amount is configured for that referer, the payment has to have exactly that amount, not just any amount of the application. The amount is looked up
//like when a payload is created: full referer, then '<origin>/*', then '*'. Without a referer, or if no amount is configured for it, nothing more is checked.
export function matchesConfiguredPaymentForReferer(request: any, originProperties: any, referer: any, origin: any): boolean {
    if(!matchesConfiguredPayment(request, originProperties, false))
        return false;

    if(typeof referer !== 'string' || referer.length == 0)
        return true;

    const expectedAmount:any = getValueForReferer(originProperties ? originProperties.fixAmount : null, referer, origin);

    if(expectedAmount == null)
        return true;

    return isSameAmount(expectedAmount, request.Amount);
}

//the fee payment for the auto release service: created by one of the applications which offer the service, a Payment of exactly the service price (native currency, in drops)
//to one of the destination accounts which are configured for that application
export function isEscrowServicePayment(params: {applicationId: any, serviceApplicationIds: string[], priceDrops: string, request: any, originProperties: any}): boolean {
    const request:any = params.request;

    if(typeof params.applicationId !== 'string' || params.applicationId.length == 0 || !Array.isArray(params.serviceApplicationIds) || !params.serviceApplicationIds.includes(params.applicationId))
        return false;

    if(typeof params.priceDrops !== 'string' || !/^[1-9][0-9]*$/.test(params.priceDrops))
        return false;

    if(!request || typeof request !== 'object' || request.TransactionType !== 'Payment')
        return false;

    if(typeof request.Amount !== 'string' || request.Amount !== params.priceDrops)
        return false;

    return matchesConfiguredPayment(request, params.originProperties, true);
}

const RIPPLE_EPOCH_OFFSET = 946684800;

//checks the escrow object which was read from a validated ledger. The release time is taken from the ledger object.
export function evaluateEscrowLedgerEntry(node: any, account: string): {valid: boolean, reason?: string, finishafter?: string} {
    if(!node || typeof node !== 'object' || node.LedgerEntryType !== 'Escrow')
        return {valid: false, reason: "not an escrow"};

    if(typeof account !== 'string' || node.Account !== account)
        return {valid: false, reason: "escrow belongs to another account"};

    if(!Number.isInteger(node.FinishAfter) || node.FinishAfter <= 0)
        return {valid: false, reason: "escrow has no FinishAfter"};

    //an escrow with a crypto condition can only be finished with its fulfillment, which the service does not have
    if(node.Condition != null)
        return {valid: false, reason: "escrow has a Condition"};

    return {valid: true, finishafter: new Date((node.FinishAfter + RIPPLE_EPOCH_OFFSET) * 1000).toISOString()};
}

export function isSameEscrow(claim: any, escrow: EscrowReference): boolean {
    return claim != null && claim.account === escrow.account && claim.sequence === escrow.sequence && claim.testnet === escrow.testnet;
}

//everything the registration needs from outside (database, ledger, transaction executor)
export interface EscrowRegistrationDeps {
    //the stored claim for a payment or null. Has to throw on errors
    getClaim(network: string, txid: string): Promise<EscrowPaymentClaim>,
    //stores the claim if the payment has none yet and returns the stored one (the existing one if there is one). Has to throw on errors
    claimPayment(network: string, txid: string, escrow: EscrowReference, info: any): Promise<EscrowPaymentClaim>,
    //short time lock, so only one caller at a time registers the escrow of a payment
    lockPayment(network: string, txid: string, lockMs: number): Promise<boolean>,
    unlockPayment(network: string, txid: string, registered: boolean): Promise<void>,
    //the escrow object from a validated ledger of the network of the escrow, null if it does not exist. Has to throw if the ledger could not be asked
    lookupEscrow(escrow: EscrowReference): Promise<any>,
    escrowExists(escrow: EscrowReference): Promise<boolean>,
    addEscrow(escrow: EscrowReference, finishafter: string): Promise<boolean>,
    sleep(ms: number): Promise<void>
}

export type EscrowRegistrationStatus = 'registered' | 'already_registered' | 'payment_used' | 'payment_already_used' | 'escrow_invalid' | 'store_failed' | 'busy';

export interface EscrowRegistrationResult {
    status: EscrowRegistrationStatus,
    reason?: string
}

export const ESCROW_LOCK_MS = 45000;
export const ESCROW_LOCK_WAIT_MS = 500;
export const ESCROW_LOCK_ATTEMPTS = 20;

//registers the escrow of a validated fee payment with the transaction executor.
// - one payment registers one escrow: the payment (network + txid) is bound to the escrow in the database before anything is registered
// - the same payment for the same escrow can be handled any number of times (webhook and frontend handle the same payload)
// - a payment whose escrow was registered and is not known to the executor any more does not register it a second time
// - the release time comes from the ledger object
//Errors of the database, the ledger or the executor are thrown: nothing is assumed in that case and the caller can try again.
export async function registerPaidEscrow(deps: EscrowRegistrationDeps, params: {network: string, txid: string, escrow: EscrowReference, info?: any}): Promise<EscrowRegistrationResult> {
    const network:string = params.network;
    const txid:string = params.txid;
    const escrow:EscrowReference = {account: params.escrow.account, sequence: params.escrow.sequence, testnet: params.escrow.testnet};

    if(typeof network !== 'string' || network.length == 0 || typeof txid !== 'string' || txid.length == 0)
        throw new Error("payment without network or transaction hash");

    const existingClaim:EscrowPaymentClaim = await deps.getClaim(network, txid);

    if(existingClaim) {
        if(!isSameEscrow(existingClaim, escrow))
            return {status: 'payment_used'};

        //handled before (other process, webhook, repeated call of the frontend)
        if(await deps.escrowExists(escrow))
            return {status: 'already_registered'};

        //the escrow of this payment was registered before and the executor does not have it any more (it was released, or the user removed it):
        //one payment registers an escrow once, it is not added again
        if(existingClaim.registered)
            return {status: 'payment_already_used'};
    }

    const check = evaluateEscrowLedgerEntry(await deps.lookupEscrow(escrow), escrow.account);

    if(!check.valid)
        return {status: 'escrow_invalid', reason: check.reason};

    const claim:EscrowPaymentClaim = await deps.claimPayment(network, txid, escrow, params.info);

    if(!claim)
        throw new Error("payment could not be stored");

    if(!isSameEscrow(claim, escrow))
        return {status: 'payment_used'};

    for(let attempt = 0; attempt < ESCROW_LOCK_ATTEMPTS; attempt++) {
        if(await deps.lockPayment(network, txid, ESCROW_LOCK_MS)) {
            let alreadyRegistered:boolean = false;
            let added:boolean = false;

            try {
                alreadyRegistered = await deps.escrowExists(escrow);

                if(!alreadyRegistered)
                    added = await deps.addEscrow(escrow, check.finishafter);
            } finally {
                try {
                    await deps.unlockPayment(network, txid, alreadyRegistered || added);
                } catch(err) {
                    //the lock runs out by itself
                }
            }

            if(alreadyRegistered)
                return {status: 'already_registered'};

            return {status: added ? 'registered' : 'store_failed'};
        }

        //another caller is registering the escrow of this payment right now
        await deps.sleep(ESCROW_LOCK_WAIT_MS);

        if(await deps.escrowExists(escrow))
            return {status: 'already_registered'};
    }

    return {status: 'busy'};
}
