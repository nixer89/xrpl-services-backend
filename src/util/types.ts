import { XummTypes } from 'xumm-sdk';

export interface GenericBackendPostRequest {
    options?: GenericBackendPostRequestOptions,
    payload: XummTypes.XummPostPayloadBodyJson
}

export interface GenericBackendPostRequestOptions {
    web?: boolean,
    pushDisabled?: boolean,
    referer?: string,
    xrplAccount?: string,
    signinToValidate?: boolean,
    issuing?: boolean,
    isRawTrx?: boolean
}

export interface TransactionValidation {
    success: boolean,
    testnet: boolean,
    txid?: string,
    error?: boolean,
    message?: string,
    payloadExpired?: boolean,
    noValidationTimeFrame?: boolean,
    redirect?: boolean,
    account?: string,
    originalPayload?: XummTypes.XummGetPayloadResponse
}

//result of the registration of an escrow for the auto release service
export interface EscrowRegistration {
    success: boolean,
    //false: the result is final for this payload. true: trying again later can succeed
    retryable: boolean,
    testnet: boolean,
    reason: string,
    message?: string,
    txResult?: TransactionValidation,
    //true if the payment is stored (EscrowPaymentCollection): a registration which did not work yet is tried again by the sweep
    stored?: boolean
}

export interface AllowedOrigins {
    origin: string,
    applicationId: string,
    destinationAccount?: string,
    destinationTag?: number,
    fixAmount?: any,
    payloadValidationTimeframe?: any,
    return_urls?: any[],
    //what the application is allowed to request when it creates a sign request (see checkPayloadPermissions in util/session.ts)
    //options.isRawTrx / options.issuing (they switch off the destination account and amount which the server sets for payments). Missing: not allowed
    allowRawTrx?: boolean,
    allowIssuing?: boolean,
    //transaction types of the sign requests (upper / lower case is ignored). Missing: all types
    allowedTransactionTypes?: string[]
}

export interface ApplicationApiKeys {
    xumm_app_id: string,
    xumm_app_secret: string
}

export interface FrontendIdPayloadCollection {
    applicationId: string,
    frontendUserId: string,
    origin: string,
    referer?: string,
    updated: Date,
    [key: string]: any,
}

export interface UserIdCollection {
    origin: string,
    applicationId: string,
    frontendUserId: string,
    xummUserId: string,
    created: Date
}

export interface XummIdPayloadCollection {
    origin: string,
    applicationId: string,
    referer?: string,
    xummUserId: string,
    [key: string]: any,
    updated: Date
}

export interface XrplAccountPayloadCollection {
    applicationId: string,
    origin: string,
    referer?: string,
    xrplAccount: string,
    xummId?: string,
    [key: string]: any,
    updated: Date
}

export interface StatisticsCollection {
    applicationId: string,
    origin: string,
    stats: any,
    updated: Date
}

export interface TrustSetCollection {
    issuer: string,
    currency: string,
    sourceAccount: string,
    updated: Date
}

export interface TransactionSevdeskCollection {
    txid: string,
    account: string,
    ip: string,
    country_code: string,
    amount_xrp: number,
    amount_eur: number,
    date: Date
}

//binds the fee payment of the escrow auto release service to the escrow it was made for (one payment = one escrow)
export interface EscrowPaymentCollection {
    network: string,
    txid: string,
    account: string,
    sequence: number,
    testnet: boolean,
    payloadId?: string,
    applicationId?: string,
    created: Date,
    lockedUntil?: Date,
    //set when the escrow was registered with the executor. An entry without 'registered' and without 'abandoned' is pending (see the sweep in util/escrowService.ts)
    registered?: Date,
    //set when the registration was given up
    abandoned?: Date,
    abandonedReason?: string,
    //attempts of the sweep
    attempts?: number,
    lastAttempt?: Date,
    lastResult?: string
}
