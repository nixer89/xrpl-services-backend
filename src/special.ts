import * as Xumm from './xumm';
import * as DB from './db';
import * as config from './util/config'
import * as fetch from 'node-fetch';
import {verifySignature} from 'verify-xrpl-signature'
import { XummTypes } from 'xumm-sdk';
import { TransactionValidation, EscrowRegistration } from './util/types';
import { Client, ConnectionError } from 'xahau'
import { isValidEscrowReference, getValueForReferer } from './util/security';
import { EscrowReference, EscrowPaymentClaim, EscrowRegistrationDeps, EscrowRegistrationResult, EscrowSweepResult, matchesConfiguredPayment, matchesConfiguredPaymentForReferer, isEscrowServicePayment, registerPaidEscrow, sweepEscrowPayments } from './util/escrowService';
import { alertLog, clean, AlertThrottle } from './util/logging';
import { matchesExpectedTransaction, getLedgerErrorCode } from './util/ledgerTransaction';
import { LedgerNodePool, LedgerLookup } from './util/ledgerNodes';
//import { FormattedTransactionType, RippleAPI } from 'ripple-lib';
require('log-timestamp');

export class Special {

    xummBackend = new Xumm.Xumm();
    db = new DB.DB();

    //TLS endpoints only, from XAHAU_NODES_MAINNET / XAHAU_NODES_TESTNET (see util/config)
    private mainNodes:string[] = config.XAHAU_NODES_MAINNET;
    private testNodes:string[] = config.XAHAU_NODES_TESTNET;

    //one shared connection per network. The node is only changed when there are connection problems (see util/ledgerNodes)
    private mainnetNodes:LedgerNodePool = new LedgerNodePool("mainnet", this.mainNodes, (node) => new Client(node), (err) => err instanceof ConnectionError);
    private testnetNodes:LedgerNodePool = new LedgerNodePool("testnet", this.testNodes, (node) => new Client(node), (err) => err instanceof ConnectionError);

    async init() {
        await this.xummBackend.init();
        await this.db.initDb("special");
        console.log("db init special done!");
        try {
            await this.mainnetNodes.connect();
        } catch(err) {
            console.log("COULD NOT CONNECT TO A MAINNET NODE! " + clean(err && err.message ? err.message : err));
        }

        try {
            await this.testnetNodes.connect();
        } catch(err) {
            console.log("COULD NOT CONNECT TO A TESTNET NODE! " + clean(err && err.message ? err.message : err));
        }
    }

    resetDBCache() {
        this.db.resetCache();
        this.xummBackend.resetDBCache();
    }

    async validFrontendUserIdToPayload(origin:string, requestParams:any, payloadType: string, referer?: string): Promise<boolean> {
        let frontendUserId:string = requestParams.frontendUserId
        let payloadId:string = requestParams.payloadId;
    
        if(frontendUserId && payloadId)
            return this.validateFrontendIdToPayloadId(await this.db.getAppIdForOrigin(origin), frontendUserId, payloadId,payloadType, referer);
        else
            return false;
    }
    
    async getPayloadInfoForFrontendId(origin: string, requestParams:any, payloadType: string, referer?: string): Promise<XummTypes.XummGetPayloadResponse> {
        if(await this.validFrontendUserIdToPayload(origin, requestParams,payloadType, referer)) {
            return this.xummBackend.getPayloadInfoByOrigin(origin, requestParams.payloadId, "getPayloadInfoForFrontendId")
        } else {
            return null;
        }
    }
    
    basicPayloadInfoValidation(payloadInfo: XummTypes.XummGetPayloadResponse): boolean {
        return payloadInfo && payloadInfo.meta && payloadInfo.payload && payloadInfo.response
            && payloadInfo.meta.exists && payloadInfo.meta.resolved && payloadInfo.meta.signed;
    }
    
    successfullPaymentPayloadValidation(payloadInfo: XummTypes.XummGetPayloadResponse): boolean {
        if(this.basicPayloadInfoValidation(payloadInfo) && 'payment' === payloadInfo.payload.tx_type.toLowerCase() && payloadInfo.meta.submit && payloadInfo.response.dispatched_result === 'tesSUCCESS') {
            //validate signature
            return verifySignature(payloadInfo.response.hex).signatureValid
        } else {
            return false;
        }
    }
    
    successfullSignInPayloadValidation(payloadInfo: XummTypes.XummGetPayloadResponse): boolean {
        if(this.basicPayloadInfoValidation(payloadInfo) && 'signin' === payloadInfo.payload.tx_type.toLowerCase() && payloadInfo.response.txid && payloadInfo.response.hex && payloadInfo.response.account) {
            //validate signature
            return verifySignature(payloadInfo.response.hex).signatureValid;
        } else {
            return false;
        }
    }

    async checkSignInToValidatePayment(siginPayloadId:string, origin: string, referer: string): Promise<TransactionValidation> {
        //console.log("signInToValidate: siginPayloadId: " + siginPayloadId + " origin: " + origin + " referer: " + referer);
        try {
            if(siginPayloadId) {
                let payloadInfo:XummTypes.XummGetPayloadResponse = await this.xummBackend.getPayloadInfoByOrigin(origin, siginPayloadId, "checkSignInToValidatePayment");

                //console.log("signInPayloadInfo:" + JSON.stringify(payloadInfo));
                if(payloadInfo && this.successfullSignInPayloadValidation(payloadInfo)) {
                    //console.log("sucessfully validated:" + JSON.stringify(payloadInfo));
                    //user signed in successfull -> check his latest payloads
                    let payloadIds:string[] = await this.db.getPayloadIdsByXrplAccountForApplicationAndReferer(referer, await this.db.getAppIdForOrigin(origin), payloadInfo.response.account, "payment");
                    //console.log("payloadIds: " + JSON.stringify(payloadIds));
                    if(payloadIds && payloadIds.length > 0) {
                        //reverse order to get latest first
                        payloadIds = payloadIds.reverse();
                        let validationInfo:any = {success: false};
                        for(let i = 0; i < payloadIds.length; i++) {
                            validationInfo = await this.validateTimedPaymentPayload(origin, referer, await this.xummBackend.getPayloadInfoByOrigin(origin, payloadIds[i], "checkSignInToValidatePayment_"));
                            //console.log("validationInfo: " + JSON.stringify(validationInfo));

                            if(validationInfo.success || validationInfo.payloadExpired)
                                return validationInfo;
                        }
                    }
                }
                
                return {
                        success: false,
                        account: payloadInfo.response.account,
                        testnet: false
                    }
            }

            return { success: false, testnet: false }
        } catch(err) {
            console.log("Error signInToValidate");
            console.log(JSON.stringify(err));
            return { success: false, testnet: false }
        }
    }

    async validateTimedPaymentPayload(origin: string, referer:string, payloadInfo: XummTypes.XummGetPayloadResponse): Promise<TransactionValidation> {
        let transactionDate:Date;
        if(this.successfullPaymentPayloadValidation(payloadInfo)) {
            transactionDate = new Date(payloadInfo.response.resolved_at)
            let appId = await this.db.getAppIdForOrigin(origin);
            let originProperties = await this.db.getOriginProperties(appId);

            if(originProperties && originProperties.payloadValidationTimeframe && JSON.stringify(originProperties.payloadValidationTimeframe).trim().length > 0) {
                //resolve validation time (own property lookups only: referer and origin come from the client)
                let validationTime:number = getValueForReferer(originProperties.payloadValidationTimeframe, referer, origin) || 0;

                if(validationTime == -1 || (transactionDate && transactionDate.setTime(transactionDate.getTime()+validationTime) > Date.now())) {
                    return this.validatePaymentOnLedger(payloadInfo, origin, referer);
                } else {
                    return { success: false, payloadExpired : true, testnet: false, account: payloadInfo.response.account};
                }
            } else {
                return { success: false, noValidationTimeFrame : true, testnet: false, account: payloadInfo.response.account };
            }
        } else {
            return { success: false, testnet: false, error: true, message: "invalid payload or transaction not successfull", account: payloadInfo.response.account}
        }
    }

    async validateFrontendIdToPayloadId(applicationId: string, frontendUserId: string, payloadId: string, payloadType: string, referer?: string): Promise<boolean> {
        let payloadIdsForFrontendId:string[];
        if(referer)
            payloadIdsForFrontendId = await this.db.getPayloadIdsByFrontendIdForApplicationAndReferer(referer, applicationId, frontendUserId, payloadType);
        else
            payloadIdsForFrontendId = await this.db.getPayloadIdsByFrontendIdForApplication(applicationId, frontendUserId, payloadType);

        //console.log("payloadIdsForFrontendId: " + JSON.stringify(payloadIdsForFrontendId));
        //console.log(payloadIdsForFrontendId.includes(payloadId));
        return payloadIdsForFrontendId.includes(payloadId);
    }

    async validateXummIdToPayloadId(applicationId: string, xummUserId: string, payloadId: string, payloadType: string, referer?: string): Promise<boolean> {
        let payloadIdsForXummUserId:string[]
        if(referer)
            payloadIdsForXummUserId = await this.db.getPayloadIdsByXummIdForApplicationAndReferer(referer, applicationId, xummUserId, payloadType);
        else
            payloadIdsForXummUserId = await this.db.getPayloadIdsByXummIdForApplication(applicationId, xummUserId, payloadType);

        return payloadIdsForXummUserId.includes(payloadId);
    }

    //used by the payment checks ('check/payment*', 'check/timed/payment*', 'check/signinToValidatePayment').
    //With ENFORCE_CONFIGURED_PAYMENT_DESTINATION a payment is only confirmed if it matches the server side configuration of the application:
    //one of the configured destination accounts (if there are any) and a configured fix amount (if there are any): the amount which is configured
    //for the referer of the check or, if the check has no referer or no amount is configured for it, one of the amounts of the application.
    //Without the setting (default) the transaction is compared with the values of its own payload, as before.
    async validatePaymentOnLedger(payloadInfo: XummTypes.XummGetPayloadResponse, origin?: string, referer?: string): Promise<TransactionValidation> {
        if(config.ENFORCE_CONFIGURED_PAYMENT_DESTINATION) {
            let matchesConfiguration:boolean = false;

            try {
                matchesConfiguration = matchesConfiguredPaymentForReferer(payloadInfo.payload.request_json, await this.db.getOriginProperties(payloadInfo.application.uuidv4), referer, origin);
            } catch(err) {
                console.log("ERROR validatePaymentOnLedger");
                console.log(err);
            }

            if(!matchesConfiguration)
                return { success: false, testnet: false, account: payloadInfo.response.account };
        }

        return this.validateTransactionOnLedger(payloadInfo);
    }

    async validateTransactionOnLedger(payloadInfo: XummTypes.XummGetPayloadResponse): Promise<TransactionValidation> {
        //console.log("validatePaymentOnLedger");
        let destinationAccount:any = null;

        if(payloadInfo && payloadInfo.payload && payloadInfo.payload.request_json && payloadInfo.payload.request_json.Destination) {
            destinationAccount = {
                account: payloadInfo.payload.request_json.Destination,
                tag: payloadInfo.payload.request_json.DestinationTag,
            }
        }

        let isTestNet:boolean = "XAHAU" != payloadInfo.response.dispatched_nodetype;
        let trxHash:string = payloadInfo.response.txid;
        
        if(trxHash && "tesSUCCESS" === payloadInfo.response.dispatched_result) {

            //do not execute on ledger verification for trustset transactions!
            if(payloadInfo.payload.tx_type === 'TrustSet') {
                return {
                    success: true,
                    testnet: isTestNet,
                    txid: trxHash,
                    account: payloadInfo.response.account,
                    originalPayload: payloadInfo
                }
            } else {
                //do on ledger verification for non trustset transactions!
                let timeString = (isTestNet ? "Test_" : "Main_") + trxHash;
                console.time(timeString);
                //asks the node of the shared connection and, if that node does not confirm the transaction, one other node (see callXrplAndValidate)
                let found = await this.callXrplAndValidate(trxHash, isTestNet, destinationAccount, payloadInfo.payload.request_json.Amount);
                //console.log("Checked " + (isTestNet ? "Testnet:" : "Mainnet:"));
                console.timeEnd(timeString);
                console.log(timeString +  ": " + found);

                if(found) {
                    return {
                        success: true,
                        testnet: isTestNet,
                        txid: trxHash,
                        account: payloadInfo.response.account,
                        originalPayload: payloadInfo
                    }
                } else {
                    return {
                        success: false,
                        testnet: isTestNet,
                        account: payloadInfo.response.account,
                        originalPayload: payloadInfo
                    }
                }
            }
        } else {
            return {
                success: false,
                testnet: isTestNet,
                account: payloadInfo.response.account,
                originalPayload: payloadInfo
            };
        }
    }

    //security: the fee payment for a server side service (escrow auto release) must go to a destination account which is configured on the server
    //for this application and must have one of the configured (fix) amounts. The client can skip the server side overwrite of Destination/Amount
    //when creating the payload (options.isRawTrx / options.issuing), so this is checked again here against the server configuration only.
    //An application without configured destination or without configured amount never matches.
    async isPaymentToConfiguredDestination(payloadInfo: XummTypes.XummGetPayloadResponse): Promise<boolean> {
        try {
            let originProperties:any = await this.db.getOriginProperties(payloadInfo.application.uuidv4);

            return matchesConfiguredPayment(payloadInfo.payload.request_json, originProperties, true);
        } catch(err) {
            console.log("ERROR isPaymentToConfiguredDestination");
            console.log(err);
            return false;
        }
    }

    //the applications which offer the escrow auto release service (config.ESCROW_SERVICE_ORIGINS resolved via the AllowedOrigins collection)
    async getEscrowServiceApplicationIds(): Promise<string[]> {
        let applicationIds:string[] = [];

        for(let i = 0; i < config.ESCROW_SERVICE_ORIGINS.length; i++) {
            let applicationId:string = await this.db.getAppIdForOrigin(config.ESCROW_SERVICE_ORIGINS[i]);

            if(applicationId && !applicationIds.includes(applicationId))
                applicationIds.push(applicationId);
        }

        return applicationIds;
    }

    //the fee payment of the escrow auto release service: created by an application which offers the service, with the price of the service,
    //to a destination account which is configured for that application
    async isEscrowServicePayment(payloadInfo: XummTypes.XummGetPayloadResponse): Promise<boolean> {
        try {
            let applicationId:string = payloadInfo.application.uuidv4;

            return isEscrowServicePayment({
                    applicationId: applicationId,
                    serviceApplicationIds: await this.getEscrowServiceApplicationIds(),
                    priceDrops: config.ESCROW_SERVICE_PRICE_DROPS,
                    request: payloadInfo.payload.request_json,
                    originProperties: await this.db.getOriginProperties(applicationId)
                }) && await this.isPaymentToConfiguredDestination(payloadInfo);
        } catch(err) {
            console.log("ERROR isEscrowServicePayment");
            console.log(err);
            return false;
        }
    }

    //reads the escrow object from a validated ledger of the network the escrow is on. Returns null if there is no such escrow.
    //Throws if the ledger could not be asked, so "unknown" is never taken for "does not exist"
    async getEscrowFromLedger(escrow: EscrowReference): Promise<any> {
        try {
            //a connection problem is answered with one more attempt on another node (see LedgerNodePool.request)
            let response:any = await this.getNodes(escrow.testnet).request({command: "ledger_entry", escrow: {owner: escrow.account, seq: escrow.sequence}, ledger_index: "validated"});

            if(!response || !response.result || !response.result.node || response.result.validated === false)
                throw new Error("unexpected ledger_entry response");

            return response.result.node;
        } catch(err) {
            if(getLedgerErrorCode(err) === 'entryNotFound')
                return null;

            throw err;
        }
    }

    //the network a payload was submitted to (as in validateTransactionOnLedger)
    private isTestnetPayload(payloadInfo: XummTypes.XummGetPayloadResponse): boolean {
        return "XAHAU" != payloadInfo.response.dispatched_nodetype;
    }

    //reports about one payload which are not bound to a stored payment are written once per hour and payload (the frontend asks several times for the same payload)
    private escrowAlerts:AlertThrottle = new AlertThrottle(60 * 60 * 1000);
    private escrowSweepRunning:boolean = false;

    //state.stored is set as soon as the payment is stored
    private escrowRegistrationDeps(payloadInfo: XummTypes.XummGetPayloadResponse, state: {stored: boolean}): EscrowRegistrationDeps {
        return {
            claimPayment: async (network, txid, escrow, info) => {
                let claim:any = await this.db.claimEscrowPayment(network, txid, escrow, info);
                state.stored = claim != null;
                return claim;
            },
            validatePayment: async () => {
                let txResult:TransactionValidation = await this.validateTransactionOnLedger(payloadInfo);
                return txResult != null && txResult.success === true;
            },
            lockPayment: (network, txid, lockMs) => this.db.lockEscrowPayment(network, txid, lockMs),
            unlockPayment: (network, txid, registered) => this.db.unlockEscrowPayment(network, txid, registered),
            lookupEscrow: (escrow) => this.getEscrowFromLedger(escrow),
            escrowExists: async (escrow) => {
                let result:any = await this.escrowExists(escrow);
                return result != null && result.success === true;
            },
            addEscrow: async (escrow, finishafter) => {
                let result:any = await this.addEscrow({account: escrow.account, sequence: escrow.sequence, finishafter: finishafter, testnet: escrow.testnet});
                return result != null && result.success === true;
            },
            abandonPayment: (network, txid, reason) => this.db.abandonEscrowPayment(network, txid, reason),
            sleep: (ms) => new Promise<void>(resolve => setTimeout(resolve, ms))
        };
    }

    //escrow auto release: checks the fee payment of a signed payment payload and registers the escrow from its custom_meta.blob with the transaction executor.
    //Used by the frontend call, by the webhook and by the sweep for the same payload, so it can be called any number of times for one payment.
    //Order: 1. the payment has to be the fee payment of the service and has to carry an escrow reference (server configuration and payload only)
    //       2. the payment is stored with its escrow (pending). 3. ledger and executor are asked (see registerPaidEscrow).
    //A payment which is stored and not registered at the end of this call is tried again by the sweep (sweepEscrowPayments).
    async registerEscrowForPayment(payloadInfo: XummTypes.XummGetPayloadResponse): Promise<EscrowRegistration> {
        let account:string = payloadInfo.response.account;
        let payloadId:string = payloadInfo.meta ? payloadInfo.meta.uuid : null;
        let applicationId:string = payloadInfo.application ? payloadInfo.application.uuidv4 : null;
        let escrow:any = payloadInfo.custom_meta ? payloadInfo.custom_meta.blob : null;

        //security: the payment has to be the fee payment of the service (application, price and destination account are taken from the server configuration only)
        if(!(await this.isEscrowServicePayment(payloadInfo))) {
            //an application which offers the service sent a payment with an escrow reference, and it is not accepted as the fee payment:
            //either somebody tries something, or the configuration does not fit (price, fixAmount, destinationAccount) and paid escrows are refused
            try {
                if(isValidEscrowReference(escrow) && (await this.getEscrowServiceApplicationIds()).includes(applicationId) && this.escrowAlerts.shouldAlert("gate|" + payloadId)) {
                    let request:any = payloadInfo.payload ? payloadInfo.payload.request_json : null;

                    alertLog("escrow auto release: a payment with an escrow reference is NOT accepted as fee payment and the escrow " + escrow.account + ":" + escrow.sequence + " is NOT registered."
                        + " Amount or destination account do not match the configuration (ESCROW_SERVICE_PRICE_DROPS: " + config.ESCROW_SERVICE_PRICE_DROPS + ", fixAmount and destinationAccount of the application)."
                        + " Amount: " + clean(request ? request.Amount : null, 120) + " Destination: " + clean(request ? request.Destination : null, 60)
                        + " Application: " + clean(applicationId, 60) + " Payload: " + clean(payloadId, 60) + " Account: " + clean(account, 60));
                }
            } catch(err) {
                //reporting must never change the result
            }

            return {success: false, retryable: false, testnet: false, reason: "payment_mismatch", message: "Your payment does not match the required destination account or amount. Auto Release could not be enabled!"};
        }

        let isTestNet:boolean = this.isTestnetPayload(payloadInfo);
        let txid:string = payloadInfo.response.txid;

        if(!isValidEscrowReference(escrow)) {
            //the fee was paid, but there is no usable escrow reference with it
            if(escrow && escrow.account && this.escrowAlerts.shouldAlert("blob|" + payloadId))
                alertLog("escrow auto release: fee payment received, but the escrow reference of the payload can not be used. No escrow is registered. Payload: " + clean(payloadId, 60) + " Account: " + clean(account, 60) + " Transaction: " + clean(txid, 80));

            return {success: false, retryable: false, testnet: isTestNet, reason: "no_escrow", message: "The transaction could not be matched to an escrow. Please contact the website owner if you think that is wrong!"};
        }

        if(typeof txid !== 'string' || txid.length == 0)
            //nothing to validate (yet)
            return {success: false, retryable: true, testnet: isTestNet, reason: "payment_not_validated", message: "The escrow account does not equal the payment account or you submitted the transaction on a different network (Main/Test)."};

        let escrowReference:EscrowReference = {account: escrow.account, sequence: escrow.sequence, testnet: escrow.testnet};
        let state:{stored: boolean} = {stored: false};
        let result:EscrowRegistrationResult;

        try {
            result = await registerPaidEscrow(this.escrowRegistrationDeps(payloadInfo, state), {
                network: isTestNet ? "XAHAUTESTNET" : "XAHAU",
                txid: txid,
                escrow: escrowReference,
                payer: account,
                paymentTestnet: isTestNet,
                info: {payloadId: payloadId, applicationId: applicationId}
            });
        } catch(err) {
            //database, ledger node or executor not available: nothing is assumed, the caller can try again
            console.log("ERROR registerEscrowForPayment: " + clean(err && err.message ? err.message : err));
            return {success: false, retryable: true, testnet: isTestNet, reason: "not_available", stored: state.stored, message: "Your escrow could not be verified right now. Please try again in a moment!"};
        }

        //the pending entry of the payment was closed by this call: reported once per payment
        if(result.abandonedNow)
            alertLog("escrow auto release: fee payment " + txid + ": the escrow " + escrowReference.account + ":" + escrowReference.sequence + (escrowReference.testnet ? " (testnet)" : "")
                + " can NOT be registered: " + result.status + (result.reason ? " (" + result.reason + ")" : "") + ". Payload: " + clean(payloadId, 60) + " Account: " + clean(account, 60));

        switch(result.status) {
            case 'registered':
            case 'already_registered':
                //same answer as a successful validation of the transaction
                return {success: true, retryable: false, testnet: isTestNet, reason: result.status, stored: true, txResult: {success: true, testnet: isTestNet, txid: txid, account: account, originalPayload: payloadInfo}};
            case 'payment_used':
                if(this.escrowAlerts.shouldAlert("used|" + payloadId))
                    alertLog("escrow auto release: payment " + txid + " is already used for another escrow. Refused for escrow " + escrowReference.account + ":" + escrowReference.sequence);

                return {success: false, retryable: false, testnet: isTestNet, reason: result.status, message: "This payment was already used to enable Auto Release for another escrow."};
            case 'payment_already_used':
                return {success: false, retryable: false, testnet: isTestNet, reason: result.status, stored: true, message: "This payment was already used to enable Auto Release. It can not be used again."};
            case 'account_or_network':
                return {success: false, retryable: false, testnet: isTestNet, reason: result.status, stored: true, message: "The escrow account does not equal the payment account or you submitted the transaction on a different network (Main/Test)."};
            case 'payment_not_validated':
                //the transaction is not validated on the ledger (yet), so this can be tried again
                return {success: false, retryable: true, testnet: isTestNet, reason: result.status, stored: true, message: "The escrow account does not equal the payment account or you submitted the transaction on a different network (Main/Test)."};
            case 'escrow_invalid':
                return {success: false, retryable: false, testnet: isTestNet, reason: result.status + (result.reason ? " (" + result.reason + ")" : ""), stored: true, message: "The escrow could not be found on the ledger, it has no release date or it has a condition. Auto Release could not be enabled!"};
            case 'store_failed':
                return {success: false, retryable: true, testnet: isTestNet, reason: result.status, stored: true, message: "Escrow could not be stored. Please contact the website owner!"};
            default:
                return {success: false, retryable: true, testnet: isTestNet, reason: result.status, stored: true, message: "Your escrow could not be verified right now. Please try again in a moment!"};
        }
    }

    //sweep: runs the registration again for a stored payment. The payload is loaded again, so everything is checked like in the first attempt
    private async registerStoredEscrowPayment(claim: EscrowPaymentClaim): Promise<EscrowRegistration> {
        if(typeof claim.applicationId !== 'string' || typeof claim.payloadId !== 'string')
            return {success: false, retryable: false, testnet: false, reason: "no_payload_id"};

        let payloadInfo:XummTypes.XummGetPayloadResponse = await this.xummBackend.getPayloadInfoByAppId(claim.applicationId, claim.payloadId, "escrow_sweep");

        if(!payloadInfo || !this.successfullPaymentPayloadValidation(payloadInfo))
            return {success: false, retryable: true, testnet: false, reason: "payload_not_available"};

        if(payloadInfo.response.txid !== claim.txid)
            return {success: false, retryable: false, testnet: false, reason: "payload_has_other_transaction"};

        return this.registerEscrowForPayment(payloadInfo);
    }

    //escrow auto release: tries the stored payments again whose escrow is not registered yet (see sweepEscrowPayments in util/escrowService.ts).
    //Called by a timer in every worker. Two workers do not work on the same payment at the same time.
    async sweepEscrowPayments(): Promise<void> {
        if(this.escrowSweepRunning)
            return;

        this.escrowSweepRunning = true;

        try {
            let result:EscrowSweepResult = await sweepEscrowPayments({
                findPending: (createdBefore, limit) => this.db.findPendingEscrowPayments(createdBefore, limit),
                takeForAttempt: (network, txid, notAttemptedSince, now) => this.db.takeEscrowPaymentForAttempt(network, txid, notAttemptedSince, now),
                register: (claim) => this.registerStoredEscrowPayment(claim),
                recordResult: (network, txid, lastResult) => this.db.setEscrowPaymentResult(network, txid, lastResult),
                abandonPayment: (network, txid, reason) => this.db.abandonEscrowPayment(network, txid, reason),
                alert: (message) => alertLog(message),
                log: (message) => console.log(clean(message, 500))
            }, new Date());

            if(result.found > 0)
                console.log("escrow sweep: " + JSON.stringify(result));
        } catch(err) {
            console.log("ERROR escrow sweep: " + clean(err && err.message ? err.message : err));
        } finally {
            this.escrowSweepRunning = false;
        }
    }

    async callBithompAndValidate(trxHash:string, testnet: boolean, destinationAccount?:any, amount?:any): Promise<boolean> {
        console.time("BITHOMP_"+trxHash)
        let found:boolean = false;
        try {
            //console.log("checking bithomp with trxHash: " + trxHash);
            //console.log("checking bithomp with testnet: " + testnet + " - destination account: " + JSON.stringify(destinationAccount) + " - amount: " + JSON.stringify(amount));
            let bithompResponse:any = await fetch.default("https://"+(testnet?'test.':'')+"xahauexplorer.com/api/v2/transaction/"+encodeURIComponent(trxHash), {headers: { "x-bithomp-token": config.BITHOMP_API_TOKEN }, timeout: 10000});
            if(bithompResponse && bithompResponse.ok) {
                let ledgerTrx:any = await bithompResponse.json();
                //console.log("got ledger transaction from " + (testnet? "testnet:": "livenet:") + JSON.stringify(ledgerTrx));

                //standard validation of successfull transaction
                if(ledgerTrx && ledgerTrx.type && ledgerTrx.type.toLowerCase() === 'payment'
                    && ledgerTrx.specification && ledgerTrx.specification.destination && (destinationAccount ? ledgerTrx.specification.destination.address === destinationAccount.account : true)
                        && (destinationAccount && destinationAccount.tag ? ledgerTrx.specification.destination.tag == destinationAccount.tag : true) && ledgerTrx.outcome  && ledgerTrx.outcome.result === 'tesSUCCESS') {

                            if(!amount) {
                                //no amount in request. Accept any amount then
                                found = true;
                            }
                            else if(!ledgerTrx.outcome.deliveredAmount) {
                                //no delivered amount -> can not validate
                                found = false;
                            }
                            //validate delivered amount
                            else if(Number.isInteger(parseInt(amount))) {
                                //handle XAH amount (compare in whole drops to avoid float rounding issues)
                                found = ledgerTrx.outcome.deliveredAmount.currency === 'XAH' && (Math.round(parseFloat(ledgerTrx.outcome.deliveredAmount.value)*1000000) == parseInt(amount));
                            } else {
                                //amount not a number so it must be a IOU
                                found = ledgerTrx.outcome.deliveredAmount.currency === amount.currency //check currency
                                    && ledgerTrx.outcome.deliveredAmount.counterparty === amount.issuer //check issuer
                                        && ledgerTrx.outcome.deliveredAmount.value === amount.value; //check value
                            }

                } else if( ledgerTrx && !(ledgerTrx.type && ledgerTrx.type.toLowerCase() === 'payment') && ledgerTrx.outcome  && ledgerTrx.outcome.result === 'tesSUCCESS') {
                    //only non payment transactions are accepted without destination/amount check
                    found = true;
                } else {
                    //transaction not valid
                    found = false;
                }
            } else {
                found = false;
            }
        } catch(err) {
            console.log("ERR validating with bithomp");
            console.log(JSON.stringify(err));
        }

        console.log("Checked Bithomp with " + (testnet ? "testnet" : "mainnet"));
        console.timeEnd("BITHOMP_"+trxHash)

        return found;
    }

    private getNodes(testnet: boolean): LedgerNodePool {
        return testnet ? this.testnetNodes : this.mainnetNodes;
    }

    //validates a transaction against the ledger:
    // 1. the node of the shared connection is asked. A validated transaction is final: it matches or it does not.
    // 2. if that node has no validated transaction with this hash (or could not be asked), one other node is asked over a short-lived connection of its own.
    //    The shared connection, which other requests are using, is not touched by that.
    // 3. if no node could be asked at all, the explorer API is used.
    async callXrplAndValidate(trxHash:string, testnet: boolean, destinationAccount?:any, amount?:any): Promise<boolean> {
        try {
            let lookup:LedgerLookup = await this.getNodes(testnet).findTransaction(trxHash);

            if(lookup.status === 'unavailable') {
                console.log("no node available for " + (testnet ? "testnet" : "mainnet") + ". calling bithomp!");
                return this.callBithompAndValidate(trxHash, testnet, destinationAccount, amount);
            }

            if(lookup.status !== 'found')
                return false;

            let check = matchesExpectedTransaction(lookup.result, destinationAccount, amount);

            if(!check.matches)
                console.log("Transaction " + clean(trxHash, 80) + " does not match the request: " + check.reason);

            return check.matches;
        } catch(err) {
            console.log("ERROR callXrplAndValidate: " + clean(err && err.message ? err.message : err));
            return false;
        }
    }

    //headers for all calls to the transaction executor. The executor key is only sent when it is configured (EXECUTOR_API_KEY)
    private executorHeaders(): any {
        return config.EXECUTOR_API_KEY ? {"x-executor-key": config.EXECUTOR_API_KEY} : {};
    }

    async addEscrow(escrow: any): Promise<any> {
        //console.log("add escrow: account: " + JSON.stringify(escrow));

        //the escrow reference comes from the client supplied custom_meta.blob, the release time from the ledger (see registerEscrowForPayment) -> validate it and only forward the known fields
        if(!isValidEscrowReference(escrow) || !(typeof escrow.finishafter === 'string' || typeof escrow.finishafter === 'number'))
            throw "invalid escrow data";

        let escrowToStore = {account: escrow.account, sequence: escrow.sequence, finishafter: escrow.finishafter, testnet: escrow.testnet};
        
        let escrowListResponse:fetch.Response = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/escrowFinish", {method: "post", headers: this.executorHeaders(), body: JSON.stringify(escrowToStore), timeout: 15000});

        if(escrowListResponse && escrowListResponse.ok) {
            return escrowListResponse.json();
        } else {
            throw "error calling escrow add api";
        }
    }

    async deleteEscrow(escrow: any): Promise<any> {
        //console.log("delete escrow: " + JSON.stringify(escrow));

        //escrow data comes from the client supplied custom_meta.blob -> validate it before building the URL
        if(!isValidEscrowReference(escrow))
            throw "invalid escrow data";
        
        let escrowListResponse:fetch.Response = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/escrowFinish/"+encodeURIComponent(escrow.account)+"/"+encodeURIComponent(String(escrow.sequence))+"/"+encodeURIComponent(String(escrow.testnet)), {method: "delete", headers: this.executorHeaders(), timeout: 15000});

        if(escrowListResponse && escrowListResponse.ok) {
            return escrowListResponse.json();
        } else {
            //console.log("NOT OKAY")
            throw "error calling escrow delete api";
        }
    }

    async escrowExists(escrow: any): Promise<any> {
        //console.log("escrowExists: " + JSON.stringify(escrow));

        //escrow data comes from the client supplied custom_meta.blob -> validate it before building the URL
        if(!isValidEscrowReference(escrow))
            throw "invalid escrow data";
        
        let escrowListResponse:fetch.Response = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/escrowFinish/exists/"+encodeURIComponent(escrow.account)+"/"+encodeURIComponent(String(escrow.sequence))+"/"+encodeURIComponent(String(escrow.testnet)), {headers: this.executorHeaders(), timeout: 15000});

        if(escrowListResponse && escrowListResponse.ok) {
            return escrowListResponse.json();
        } else {
            //console.log("NOT OKAY")
            throw "error calling escrowExists api";
        }
    }

    async loadEscrowsForAccount(accountInfo: any) {
        //console.log("loading escrows for account: " + accountInfo.account + " on " + (accountInfo.testnet ? "Testnet" : "Mainnet"));
        
        //only forward the known fields with the expected types
        if(!accountInfo || typeof accountInfo.account !== 'string' || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(accountInfo.account) || (accountInfo.testnet != null && typeof accountInfo.testnet !== 'boolean'))
            throw "invalid account info";

        let escrowListResponse:fetch.Response = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/escrows", {method: "post", headers: this.executorHeaders(), body: JSON.stringify({account: accountInfo.account, testnet: accountInfo.testnet}), timeout: 15000});

        if(escrowListResponse && escrowListResponse.ok) {
            return escrowListResponse.json();
        } else {
            throw "error calling escrow list api";
        }
    }

    async getEscrowNextOrLastRelease(next:boolean): Promise<any> {
        //console.log("loading getEscrowNextOrLastRelease");
        let escrowCountStats:fetch.Response = null;

        if(next)
            escrowCountStats = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/stats/nextRelease", {headers: this.executorHeaders(), timeout: 15000});
        else
            escrowCountStats = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/stats/lastRelease", {headers: this.executorHeaders(), timeout: 15000});

        if(escrowCountStats && escrowCountStats.ok) {
            return escrowCountStats.json();
        } else {
            throw "error calling getEscrowNextOrLastRelease";
        }
    }

    async getEscrowCurrentCount(): Promise<any> {
        //console.log("loading getEscrowCurrentCount");
        
        let escrowCountStats:fetch.Response = await fetch.default(config.TRANSACTION_EXECUTOR_API+"/api/v1/stats/currentCount", {headers: this.executorHeaders(), timeout: 15000});

        if(escrowCountStats && escrowCountStats.ok) {
            return escrowCountStats.json();
        } else {
            throw "error calling getEscrowCurrentCount";
        }
    }

    async getHottestTrustlines(leastTime: Date): Promise<any[]> {
        //console.log("loading getHottestTrustlines");
        try {
            return this.db.getHottestToken(leastTime);
        } catch(err) {
            console.log(err);
        }
    }
}