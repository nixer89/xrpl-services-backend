//evaluation of a transaction which was read from a ledger node. No network access in here

//compares the result of a 'tx' request (validated transaction) with what the payload asked for.
// - Payment: has to be successful, to the expected destination (and tag) and has to have delivered the expected amount
// - everything else: has to be successful
//reason is set when the transaction does not match (for the log)
export function matchesExpectedTransaction(result: any, destinationAccount?: any, amount?: any): {matches: boolean, reason?: string} {
    if(!result || typeof result !== 'object')
        return {matches: false, reason: "no transaction"};

    //API v2 puts the transaction fields into result.tx_json, API v1 keeps them on result. meta and validated stay on result in both.
    //Do NOT rely on only one layout: the fields would be undefined and payments would fall through to the generic tesSUCCESS branch below.
    const txJson:any = result.tx_json || result;
    const meta:any = result.meta && typeof result.meta === 'object' ? result.meta : null;

    if(txJson && txJson.TransactionType === "Payment") {

        if(!meta || meta.TransactionResult !== 'tesSUCCESS')
            return {matches: false, reason: "payment was not successful"};

        if(destinationAccount && !(txJson.Destination === destinationAccount.account && (!destinationAccount.tag || txJson.DestinationTag == destinationAccount.tag)))
            return {matches: false, reason: "payment went to another destination account or tag"};

        if(!amount) {
            //no amount in request. Accept any amount then
            return {matches: true};
        }
        //validate delivered amount
        else if(!isNaN(amount) && typeof meta.delivered_amount === 'string') {
            //handle native amount (drops)
            return meta.delivered_amount === amount ? {matches: true} : {matches: false, reason: "delivered amount differs"};

        } else if(meta.delivered_amount && typeof meta.delivered_amount === 'object' && 'currency' in meta.delivered_amount && typeof amount === 'object') {
            //amount not a number so it must be a IOU (MPT amounts have no currency/issuer and are rejected)
            const deliveredIou:any = meta.delivered_amount;

            return (deliveredIou.currency === amount.currency //check currency
                    && deliveredIou.issuer === amount.issuer //check issuer
                        && Number(deliveredIou.value) === Number(amount.value)) //check value (numeric, "1" equals "1.0")
                ? {matches: true} : {matches: false, reason: "delivered amount differs"};

        } else {
            return {matches: false, reason: "delivered amount can not be compared with the requested amount"};
        }

    } else if(meta && meta.TransactionResult === 'tesSUCCESS') {
        return {matches: true};
    } else {
        //transaction not valid
        return {matches: false, reason: "transaction was not successful"};
    }
}

//error answer of a ledger node (the request reached the node and the node answered with an error, e.g. 'txnNotFound' or 'entryNotFound')
export function getLedgerErrorCode(err: any): string {
    return err && err.data && typeof err.data === 'object' && typeof err.data.error === 'string' ? err.data.error : null;
}
