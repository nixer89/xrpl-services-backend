import { getValueForReferer } from './security';

//rules for the escrow auto release service. No database / network access in here: everything from outside is passed in

export interface EscrowReference {
    account: string,
    sequence: number,
    testnet: boolean
}

//stored entry of one fee payment: it binds the payment to one escrow. An entry which is neither registered nor given up is pending
export interface EscrowPaymentClaim {
    network: string,
    txid: string,
    account: string,
    sequence: number,
    testnet: boolean,
    payloadId?: string,
    applicationId?: string,
    created?: any,
    //set when the escrow of this payment was registered with the executor
    registered?: any,
    //set when the registration was given up (the escrow can not be registered, or it did not work within 24 hours)
    abandoned?: any,
    lastResult?: string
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

//compares the configuration of an application which offers the service with the price of the service. Returns what does not fit (nothing: empty list).
//With one of these problems no payment of the application is accepted by isEscrowServicePayment
export function escrowServiceConfigProblems(originProperties: any, priceDrops: string): string[] {
    const problems:string[] = [];
    const amounts:any[] = ownValues(originProperties ? originProperties.fixAmount : null);
    const destinations:any[] = ownValues(originProperties ? originProperties.destinationAccount : null);

    if(!amounts.some(amount => amount != null && typeof amount !== 'object' && String(amount) === priceDrops))
        problems.push("none of its fixAmount values equals ESCROW_SERVICE_PRICE_DROPS (" + priceDrops + ")");

    if(!destinations.some(destination => destination && typeof destination === 'object' && typeof destination.account === 'string' && destination.account.length > 0))
        problems.push("it has no destinationAccount");

    return problems;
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
    //stores the payment with its escrow if the payment is not stored yet, and returns the stored entry (the existing one if there is one).
    //A new entry is pending: the sweep comes back to it until it is registered or given up. Has to throw on errors
    claimPayment(network: string, txid: string, escrow: EscrowReference, info: any): Promise<EscrowPaymentClaim>,
    //true if the payment is a validated transaction on the ledger which matches its request
    validatePayment(): Promise<boolean>,
    //short time lock, so only one caller at a time registers the escrow of a payment
    lockPayment(network: string, txid: string, lockMs: number): Promise<boolean>,
    unlockPayment(network: string, txid: string, registered: boolean): Promise<void>,
    //the escrow object from a validated ledger of the network of the escrow, null if it does not exist. Has to throw if the ledger could not be asked
    lookupEscrow(escrow: EscrowReference): Promise<any>,
    escrowExists(escrow: EscrowReference): Promise<boolean>,
    addEscrow(escrow: EscrowReference, finishafter: string): Promise<boolean>,
    //closes the pending entry of a payment whose escrow can not be registered. True only for the one caller which closed it
    abandonPayment(network: string, txid: string, reason: string): Promise<boolean>,
    sleep(ms: number): Promise<void>
}

export type EscrowRegistrationStatus = 'registered' | 'already_registered' | 'payment_used' | 'payment_already_used' | 'account_or_network' | 'payment_not_validated'
                                        | 'escrow_invalid' | 'store_failed' | 'busy';

export interface EscrowRegistrationResult {
    status: EscrowRegistrationStatus,
    reason?: string,
    //true if this call closed the pending entry of the payment. That happens once per payment, so the caller can report it once
    abandonedNow?: boolean
}

export const ESCROW_LOCK_MS = 45000;
export const ESCROW_LOCK_WAIT_MS = 500;
export const ESCROW_LOCK_ATTEMPTS = 20;

//a result which will not change: the pending entry is closed, so the sweep does not try it again
async function closePayment(deps: EscrowRegistrationDeps, network: string, txid: string, status: EscrowRegistrationStatus, reason?: string): Promise<EscrowRegistrationResult> {
    let abandonedNow:boolean = false;

    try {
        abandonedNow = (await deps.abandonPayment(network, txid, status + (reason ? " (" + reason + ")" : ""))) === true;
    } catch(err) {
        //the entry stays pending: the sweep comes back to it and closes it then
    }

    return {status: status, reason: reason, abandonedNow: abandonedNow};
}

//registers the escrow of a fee payment with the transaction executor. The caller has checked that the payment is the fee payment of the service
//(application, price, destination account) and that the escrow reference has the right format.
// - the payment (network + txid) is stored with its escrow before the ledger or the executor are asked. From then on it is not lost:
//   if this call does not get to the end (node or executor not available, process stopped), the sweep tries it again
// - one payment registers one escrow: the stored entry binds the payment to the escrow
// - the same payment for the same escrow can be handled any number of times (webhook, frontend and sweep handle the same payload)
// - a payment whose escrow was registered and is not known to the executor any more does not register it a second time
// - the release time comes from the ledger object
//Errors of the database, the ledger or the executor are thrown: nothing is assumed in that case and the caller can try again.
export async function registerPaidEscrow(deps: EscrowRegistrationDeps, params: {network: string, txid: string, escrow: EscrowReference, payer: string, paymentTestnet: boolean, info?: any}): Promise<EscrowRegistrationResult> {
    const network:string = params.network;
    const txid:string = params.txid;
    const escrow:EscrowReference = {account: params.escrow.account, sequence: params.escrow.sequence, testnet: params.escrow.testnet};

    if(typeof network !== 'string' || network.length == 0 || typeof txid !== 'string' || txid.length == 0)
        throw new Error("payment without network or transaction hash");

    const claim:EscrowPaymentClaim = await deps.claimPayment(network, txid, escrow, params.info);

    if(!claim)
        throw new Error("payment could not be stored");

    if(!isSameEscrow(claim, escrow))
        return {status: 'payment_used'};

    if(claim.registered) {
        //handled before (other process, webhook, repeated call of the frontend)
        if(await deps.escrowExists(escrow))
            return {status: 'already_registered'};

        //the executor does not have the escrow any more (it was released, or the user removed it): it is not added again
        return {status: 'payment_already_used'};
    }

    //the payer has to be the owner of the escrow. A payment on the main network can also pay for an escrow on the test network
    if(typeof params.payer !== 'string' || params.payer !== escrow.account || !(params.paymentTestnet === escrow.testnet || (escrow.testnet === true && params.paymentTestnet === false)))
        return closePayment(deps, network, txid, 'account_or_network');

    if((await deps.validatePayment()) !== true)
        return {status: 'payment_not_validated'};

    const check = evaluateEscrowLedgerEntry(await deps.lookupEscrow(escrow), escrow.account);

    if(!check.valid)
        return closePayment(deps, network, txid, 'escrow_invalid', check.reason);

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

//sweep: pending payments are tried again

//a stored payment is tried again by the sweep when it is older than this
export const ESCROW_SWEEP_MIN_AGE_MS = 10 * 60 * 1000;
//time between two runs of the sweep (per worker)
export const ESCROW_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
//a payment which was tried by one worker is not tried by another one before this time has passed
export const ESCROW_SWEEP_RETRY_MS = 4 * 60 * 1000;
//after this time a payment is given up
export const ESCROW_SWEEP_GIVE_UP_MS = 24 * 60 * 60 * 1000;
//payments per run
export const ESCROW_SWEEP_BATCH = 25;

export interface EscrowSweepDeps {
    //the payments which were stored before the given time and are neither registered nor given up (the ones which were not tried for the longest time first)
    findPending(createdBefore: Date, limit: number): Promise<EscrowPaymentClaim[]>,
    //marks the payment as tried now. False if another worker did that after notAttemptedSince or if the payment is not pending any more
    takeForAttempt(network: string, txid: string, notAttemptedSince: Date, now: Date): Promise<boolean>,
    //runs the registration for the stored payment again
    register(claim: EscrowPaymentClaim): Promise<{success: boolean, retryable: boolean, reason: string}>,
    recordResult(network: string, txid: string, result: string): Promise<void>,
    //closes the pending entry. True only for the one caller which closed it
    abandonPayment(network: string, txid: string, reason: string): Promise<boolean>,
    alert(message: string): void,
    log(message: string): void
}

export interface EscrowSweepResult {
    found: number,
    tried: number,
    registered: number,
    failed: number,
    abandoned: number,
    skipped: number
}

function describeError(err: any): string {
    return String(err && err.message ? err.message : err).substring(0, 200);
}

//one run of the sweep. Every pending payment which is old enough is registered again with the normal registration (which uses the lock of the payment,
//so two workers or the sweep and a request do not register the same escrow twice). A payment which is still pending after 24 hours is given up:
//exactly one ALERT is written for it, by the worker which closed its entry.
export async function sweepEscrowPayments(deps: EscrowSweepDeps, now: Date): Promise<EscrowSweepResult> {
    const result:EscrowSweepResult = {found: 0, tried: 0, registered: 0, failed: 0, abandoned: 0, skipped: 0};
    const pending:EscrowPaymentClaim[] = await deps.findPending(new Date(now.getTime() - ESCROW_SWEEP_MIN_AGE_MS), ESCROW_SWEEP_BATCH);

    if(!Array.isArray(pending))
        return result;

    result.found = pending.length;

    for(let i = 0; i < pending.length; i++) {
        const claim:EscrowPaymentClaim = pending[i];

        try {
            const age:number = now.getTime() - new Date(claim.created).getTime();

            //no usable date counts as too old
            if(!(age < ESCROW_SWEEP_GIVE_UP_MS)) {
                const lastResult:string = claim.lastResult ? String(claim.lastResult) : "unknown";

                if(await deps.abandonPayment(claim.network, claim.txid, "not registered within 24 hours, last result: " + lastResult)) {
                    result.abandoned++;
                    deps.alert("escrow auto release: payment " + claim.txid + " (" + claim.network + ") was received but the escrow " + claim.account + ":" + claim.sequence
                        + " could not be registered within 24 hours. It is NOT tried again. Last result: " + lastResult + " Payload: " + claim.payloadId);
                } else {
                    result.skipped++;
                }

                continue;
            }

            if(!(await deps.takeForAttempt(claim.network, claim.txid, new Date(now.getTime() - ESCROW_SWEEP_RETRY_MS), now))) {
                result.skipped++;
                continue;
            }

            result.tried++;

            let outcome:{success: boolean, retryable: boolean, reason: string};

            try {
                outcome = await deps.register(claim);
            } catch(err) {
                outcome = {success: false, retryable: true, reason: "error: " + describeError(err)};
            }

            if(outcome && outcome.success === true) {
                result.registered++;
                deps.log("escrow sweep: escrow " + claim.account + ":" + claim.sequence + " of payment " + claim.txid + " is registered now");
            } else {
                result.failed++;

                const reason:string = outcome && outcome.reason ? String(outcome.reason).substring(0, 200) : "unknown";
                deps.log("escrow sweep: payment " + claim.txid + " for escrow " + claim.account + ":" + claim.sequence + " is not registered yet: " + reason);

                try {
                    await deps.recordResult(claim.network, claim.txid, reason);
                } catch(err) {
                    //only information for the log of a later run
                }
            }
        } catch(err) {
            result.failed++;
            deps.log("escrow sweep: error with payment " + claim.txid + ": " + describeError(err));
        }
    }

    return result;
}
