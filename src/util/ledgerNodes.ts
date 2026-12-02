import { clean } from './logging';
import { getLedgerErrorCode } from './ledgerTransaction';

//connections to the ledger nodes of one network. The ledger library is passed in (createClient / isConnectionError), so there is no network code in here

//the part of the ledger client which is used
export interface LedgerClient {
    isConnected(): boolean,
    connect(): Promise<void>,
    disconnect(): Promise<void>,
    request(request: any): Promise<any>
}

//result of a transaction lookup on one ledger node
// found: validated transaction (final). notfound / notvalidated: the node answered, but has no validated transaction with this hash (yet).
// unavailable: the node could not be asked
export interface LedgerLookup {
    status: 'found' | 'notfound' | 'notvalidated' | 'unavailable',
    result?: any
}

export interface LedgerNodePoolOptions {
    //the shared connection is not replaced more often than this
    switchMinIntervalMs?: number,
    //upper limit for short-lived connections which are open at the same time (second lookup of a transaction on another node)
    maxSecondLookups?: number,
    //a transaction which is not validated yet is asked for again: how often and how long to wait in between
    validationRetries?: number,
    validationWaitMs?: number
}

export class LedgerNodePool {

    private currentNode:number = 0;
    private client:LedgerClient;

    //node switch which is running right now (only one at a time)
    private nodeSwitch:Promise<void> = null;
    private lastNodeSwitch:number = 0;

    //second lookups which are running right now, by transaction hash
    private secondLookups:Map<string, Promise<LedgerLookup>> = new Map();

    private switchMinIntervalMs:number;
    private maxSecondLookups:number;
    private validationRetries:number;
    private validationWaitMs:number;

    constructor(private name: string, private nodes: string[], private createClient: (node: string) => LedgerClient, private isConnectionError: (err: any) => boolean, options?: LedgerNodePoolOptions) {
        if(!Array.isArray(nodes) || nodes.length == 0)
            throw new Error("no ledger nodes for " + name);

        this.switchMinIntervalMs = options && options.switchMinIntervalMs != null ? options.switchMinIntervalMs : 3000;
        this.maxSecondLookups = options && options.maxSecondLookups != null ? options.maxSecondLookups : 10;
        this.validationRetries = options && options.validationRetries != null ? options.validationRetries : 4;
        this.validationWaitMs = options && options.validationWaitMs != null ? options.validationWaitMs : 1500;

        this.client = this.createClient(this.nodes[0]);
    }

    //the shared connection
    getClient(): LedgerClient {
        return this.client;
    }

    getCurrentNode(): string {
        return this.nodes[this.currentNode];
    }

    //connects the shared connection. If that fails, the next node is tried once
    async connect(): Promise<void> {
        try {
            await this.client.connect();
        } catch(err) {
            console.log("COULD NOT CONNECT TO " + this.getCurrentNode() + " (" + this.name + "): " + clean(err && err.message ? err.message : err));

            await this.switchNodes(this.client);
        }
    }

    //replaces the shared connection with a connection to the next node of the list. Only used for connection problems.
    //Only one switch runs at a time: callers which arrive while a switch is running wait for that one instead of starting another.
    //failedClient: the connection the caller had the problem with. If it is not the shared connection anymore, the switch has been done already.
    async switchNodes(failedClient?: LedgerClient): Promise<void> {
        if(this.nodeSwitch)
            return this.nodeSwitch;

        if(failedClient && failedClient !== this.client)
            return;

        //no back and forth between the nodes when all of them have problems
        if(Date.now() - this.lastNodeSwitch < this.switchMinIntervalMs)
            throw new Error("node was switched a moment ago");

        let nodeSwitch:Promise<void> = this.connectToNextNode().finally(() => {
            this.nodeSwitch = null;
        });

        this.nodeSwitch = nodeSwitch;

        return nodeSwitch;
    }

    private async connectToNextNode(): Promise<void> {
        console.log("SWITCHING NODES!!! (" + this.name + ")");

        let oldClient:LedgerClient = this.client;

        this.lastNodeSwitch = Date.now();
        this.currentNode = (this.currentNode + 1) % this.nodes.length;

        let newClient:LedgerClient = this.createClient(this.nodes[this.currentNode]);
        this.client = newClient;

        try {
            await oldClient.disconnect();
        } catch(err) {
            //the old connection is not used anymore
        }

        console.log("connecting to " + this.getCurrentNode());
        await newClient.connect();
    }

    //sends a request over the shared connection. A connection problem (not connected, disconnected, timeout) switches the node and the request is sent once more.
    //Error answers of the node are thrown as they are and never switch the node.
    async request(request: any): Promise<any> {
        for(let attempt = 0; attempt < 2; attempt++) {
            let client:LedgerClient = this.client;

            try {
                if(!client.isConnected()) {
                    console.log("wss not connected for " + this.name + ". Connecting to " + this.getCurrentNode());
                    await client.connect();
                }

                return await client.request(request);
            } catch(err) {
                if(attempt == 0 && this.isConnectionError(err)) {
                    console.log("connection problem with " + this.getCurrentNode() + ": " + clean(err && err.message ? err.message : err));

                    try {
                        await this.switchNodes(client);
                    } catch(switchError) {
                        console.log("could not connect to " + this.getCurrentNode());
                    }
                } else {
                    throw err;
                }
            }
        }

        throw new Error("ledger not available");
    }

    //asks for a transaction on the given connection. Only validated transactions are final, so a just submitted transaction gets a few seconds to be validated.
    //Throws on connection problems and on error answers of the node
    private async requestTransaction(client: LedgerClient, trxHash: string): Promise<LedgerLookup> {
        let transactionRequest:any = {
            command: "tx",
            transaction: trxHash
        }

        let transaction:any = await client.request(transactionRequest);

        for(let i = 0; i < this.validationRetries && transaction && transaction.result && transaction.result.validated !== true; i++) {
            await new Promise(resolve => setTimeout(resolve, this.validationWaitMs));
            transaction = await client.request(transactionRequest);
        }

        if(!transaction || !transaction.result)
            return {status: 'notfound'};

        if(transaction.result.validated !== true) {
            console.log("Transaction not validated yet: " + clean(trxHash, 80));
            return {status: 'notvalidated'};
        }

        return {status: 'found', result: transaction.result};
    }

    //lookup on the shared connection. The node is only switched when there is a connection problem,
    //never because of what the node answered: a transaction which is not found leaves the connection as it is.
    async lookupTransaction(trxHash: string): Promise<LedgerLookup> {
        for(let attempt = 0; attempt < 2; attempt++) {
            let client:LedgerClient = this.client;

            try {
                if(!client.isConnected()) {
                    console.log("wss not connected for " + this.name + ". Connecting to " + this.getCurrentNode());
                    await client.connect();
                }

                return await this.requestTransaction(client, trxHash);
            } catch(err) {
                if(this.isConnectionError(err)) {
                    console.log("connection problem with " + this.getCurrentNode() + ": " + clean(err && err.message ? err.message : err));

                    if(attempt == 0) {
                        try {
                            await this.switchNodes(client);
                        } catch(switchError) {
                            console.log("could not connect to " + this.getCurrentNode());
                        }
                    }
                } else if(getLedgerErrorCode(err) === 'txnNotFound') {
                    return {status: 'notfound'};
                } else {
                    //another answer of the node (e.g. too busy): this node can not tell right now
                    console.log("unexpected answer from " + this.getCurrentNode() + ": " + clean(getLedgerErrorCode(err) || (err && err.message ? err.message : err)));
                    return {status: 'unavailable'};
                }
            }
        }

        return {status: 'unavailable'};
    }

    //looks a transaction up:
    // 1. the node of the shared connection is asked. A validated transaction is final.
    // 2. if that node has no validated transaction with this hash (or could not be asked), one other node is asked over a short-lived connection of its own.
    //status 'unavailable' means that no node could be asked at all
    async findTransaction(trxHash: string): Promise<LedgerLookup> {
        let lookup:LedgerLookup = await this.lookupTransaction(trxHash);

        if(lookup.status === 'found')
            return lookup;

        console.log("Transaction " + clean(trxHash, 80) + " not confirmed by " + this.getCurrentNode() + " (" + lookup.status + "). Asking another node.");

        let secondLookup:LedgerLookup = await this.lookupTransactionOnOtherNode(trxHash);

        if(secondLookup.status === 'found')
            return secondLookup;

        return {status: lookup.status !== 'unavailable' ? lookup.status : secondLookup.status};
    }

    //second lookup on the next node of the list over a short-lived connection of its own, which is closed again afterwards.
    //(only one node in the list: the same node is asked again over a new connection)
    //The shared connection, which other requests are using, is not touched.
    //Lookups for the same transaction share one connection and the number of these connections is limited.
    async lookupTransactionOnOtherNode(trxHash: string): Promise<LedgerLookup> {
        let running:Promise<LedgerLookup> = this.secondLookups.get(trxHash);

        if(running)
            return running;

        if(this.secondLookups.size >= this.maxSecondLookups) {
            console.log("too many second lookups at the same time. Not asking another node for " + clean(trxHash, 80));
            return {status: 'unavailable'};
        }

        let node:string = this.nodes[(this.currentNode + 1) % this.nodes.length];

        let lookup:Promise<LedgerLookup> = (async (): Promise<LedgerLookup> => {
            let client:LedgerClient = null;

            try {
                client = this.createClient(node);
                await client.connect();

                return await this.requestTransaction(client, trxHash);
            } catch(err) {
                if(getLedgerErrorCode(err) === 'txnNotFound')
                    return {status: 'notfound'};

                console.log("second lookup on " + node + " failed: " + clean(getLedgerErrorCode(err) || (err && err.message ? err.message : err)));
                return {status: 'unavailable'};
            } finally {
                this.secondLookups.delete(trxHash);

                try {
                    if(client)
                        await client.disconnect();
                } catch(err) {
                    //nothing to do
                }
            }
        })();

        this.secondLookups.set(trxHash, lookup);

        return lookup;
    }
}
