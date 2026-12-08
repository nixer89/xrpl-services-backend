import { MongoClient } from "mongodb";
import * as config from "../util/config";

//Sets the fields of the AllowedOrigins collection which say what an application is allowed to request when it creates a sign request
//(allowRawTrx, allowIssuing, allowedTransactionTypes, see checkPayloadPermissions in util/session.ts).
//
//  npm run set:origin-permissions              prints what would be changed, writes nothing
//  npm run set:origin-permissions -- --apply   writes the changes
//
//The database is the one of the server (MONGO_URL / DB_IP, database name below). Run it on both instances before SESSION_ENFORCEMENT is set to 'enforce':
//without the fields the options 'isRawTrx' and 'issuing' are refused for every application.
//After '--apply' the server has to be restarted (reloaded): every worker keeps the AllowedOrigins collection in memory.

export interface OriginPermissions {
    //the application is found by one of its origins. An origin which is not in the database is reported and skipped
    origins: string[],
    allowRawTrx: boolean,
    allowIssuing: boolean,
    //not set: the application can use all transaction types (the field is removed from the database)
    allowedTransactionTypes?: string[]
}

//the database of this instance (the same name as in db.ts)
const DATABASE = 'XahauXummBackend';

//THE VALUES. Change them here.
//The lists of transaction types come from reading the source of each xApp and are to be confirmed by the owners of the xApps.
export const PERMISSIONS:OriginPermissions[] = [
    {origins: ['https://xrpl.services', 'https://xahau.services'], allowRawTrx: true, allowIssuing: true},
    {origins: ['https://tokentrasher-xapp.xrpl.services'], allowRawTrx: true, allowIssuing: false, allowedTransactionTypes: ['Payment', 'TrustSet', 'OfferCreate', 'OfferCancel']},
    {origins: ['https://escrowcreate-xapp.xrpl.services'], allowRawTrx: false, allowIssuing: false, allowedTransactionTypes: ['SignIn', 'Payment', 'EscrowCreate']},
    {origins: ['https://blackhole-xapp.xrpl.services'], allowRawTrx: false, allowIssuing: true, allowedTransactionTypes: ['SignIn', 'Payment', 'AccountSet', 'SetRegularKey', 'SignerListSet']}
];

export interface PermissionChange {
    //the document of the AllowedOrigins collection
    id: any,
    origin: string,
    applicationId: string,
    //found by this origin of the list above
    foundBy: string,
    before: {allowRawTrx: any, allowIssuing: any, allowedTransactionTypes: any},
    after: {allowRawTrx: boolean, allowIssuing: boolean, allowedTransactionTypes?: string[]},
    //what has to be written. Both empty: the document already has the values
    set: any,
    unset: string[]
}

export interface PermissionPlan {
    changes: PermissionChange[],
    //origins of the list which are not in the database
    notFound: string[],
    //applications which are named by two entries of the list with different values: nothing is changed for them
    conflicts: string[]
}

function sameList(a: any, b: any): boolean {
    return Array.isArray(a) && Array.isArray(b) && a.length == b.length && a.every((entry, i) => entry === b[i]);
}

//compares the documents of the AllowedOrigins collection with the list. No database access in here.
//An application can have more than one document: all documents of the application get the values
export function planPermissionChanges(documents: any[], permissions: OriginPermissions[]): PermissionPlan {
    let plan:PermissionPlan = {changes: [], notFound: [], conflicts: []};
    //application -> the entry of the list which was found for it
    let byApplication:Map<string, {entry: OriginPermissions, foundBy: string}> = new Map();

    for(let i = 0; i < permissions.length; i++) {
        for(let j = 0; j < permissions[i].origins.length; j++) {
            const origin:string = permissions[i].origins[j];
            const matches:any[] = documents.filter(document => document && typeof document.origin === 'string' && document.origin.split(',').includes(origin) && typeof document.applicationId === 'string' && document.applicationId.length > 0);

            if(matches.length == 0) {
                plan.notFound.push(origin);
                continue;
            }

            for(let k = 0; k < matches.length; k++) {
                const applicationId:string = matches[k].applicationId;
                const known = byApplication.get(applicationId);

                if(!known)
                    byApplication.set(applicationId, {entry: permissions[i], foundBy: origin});
                else if(known.entry !== permissions[i] && !plan.conflicts.includes(applicationId))
                    plan.conflicts.push(applicationId);
            }
        }
    }

    byApplication.forEach((found, applicationId) => {
        if(plan.conflicts.includes(applicationId))
            return;

        const entry:OriginPermissions = found.entry;

        for(let i = 0; i < documents.length; i++) {
            const document:any = documents[i];

            if(!document || document.applicationId !== applicationId)
                continue;

            let change:PermissionChange = {
                id: document._id,
                origin: document.origin,
                applicationId: applicationId,
                foundBy: found.foundBy,
                before: {allowRawTrx: document.allowRawTrx, allowIssuing: document.allowIssuing, allowedTransactionTypes: document.allowedTransactionTypes},
                after: {allowRawTrx: entry.allowRawTrx, allowIssuing: entry.allowIssuing},
                set: {},
                unset: []
            };

            if(document.allowRawTrx !== entry.allowRawTrx)
                change.set.allowRawTrx = entry.allowRawTrx;

            if(document.allowIssuing !== entry.allowIssuing)
                change.set.allowIssuing = entry.allowIssuing;

            if(Array.isArray(entry.allowedTransactionTypes)) {
                change.after.allowedTransactionTypes = entry.allowedTransactionTypes.slice();

                if(!sameList(document.allowedTransactionTypes, entry.allowedTransactionTypes))
                    change.set.allowedTransactionTypes = entry.allowedTransactionTypes.slice();
            } else if(document.allowedTransactionTypes !== undefined) {
                change.unset.push('allowedTransactionTypes');
            }

            plan.changes.push(change);
        }
    });

    return plan;
}

function hasChange(change: PermissionChange): boolean {
    return Object.keys(change.set).length > 0 || change.unset.length > 0;
}

function show(values: any): string {
    return "allowRawTrx=" + JSON.stringify(values.allowRawTrx) + " allowIssuing=" + JSON.stringify(values.allowIssuing)
        + " allowedTransactionTypes=" + (values.allowedTransactionTypes === undefined ? "not set (all types)" : JSON.stringify(values.allowedTransactionTypes));
}

async function main() {
    const apply:boolean = process.argv.slice(2).includes('--apply');
    const unknown:string[] = process.argv.slice(2).filter(argument => argument !== '--apply');

    if(unknown.length > 0) {
        console.log("unknown argument: " + unknown.join(' ') + " (the only argument is --apply)");
        process.exit(2);
    }

    //the connection string is never printed: it can contain credentials
    const connection:MongoClient = await MongoClient.connect(config.MONGO_URL);

    try {
        process.exitCode = await run(connection, apply);
    } finally {
        await connection.close();
    }
}

async function run(connection: MongoClient, apply: boolean): Promise<number> {
    const database = connection.db(DATABASE);

    //nothing is created: a database without the collection is the wrong database
    if((await database.listCollections({name: 'AllowedOrigins'}).toArray()).length == 0) {
        console.log("the database '" + DATABASE + "' has no AllowedOrigins collection. Nothing was changed");
        return 1;
    }

    const collection = database.collection('AllowedOrigins');
    const documents:any[] = await collection.find({}).toArray();
    const plan:PermissionPlan = planPermissionChanges(documents, PERMISSIONS);

    console.log(apply ? "MODE: --apply, the changes are written" : "MODE: dry run, nothing is written (use --apply to write)");
    console.log("documents in AllowedOrigins: " + documents.length);

    for(let i = 0; i < plan.notFound.length; i++)
        console.log("NOT FOUND: no application has the origin " + plan.notFound[i] + " in this database (skipped)");

    for(let i = 0; i < plan.conflicts.length; i++)
        console.log("CONFLICT: application " + plan.conflicts[i] + " is named by two entries of the list with different values. Nothing is changed for it");

    let written:number = 0;

    for(let i = 0; i < plan.changes.length; i++) {
        const change:PermissionChange = plan.changes[i];

        console.log("");
        console.log("application " + change.applicationId + " (found by " + change.foundBy + ")");
        console.log("  origin(s): " + change.origin);
        console.log("  now:       " + show(change.before));

        if(!hasChange(change)) {
            console.log("  no change");
            continue;
        }

        console.log("  " + (apply ? "new:       " : "would be:  ") + show(change.after));

        if(apply) {
            let update:any = {};

            if(Object.keys(change.set).length > 0)
                update.$set = change.set;

            if(change.unset.length > 0) {
                update.$unset = {};
                change.unset.forEach(field => update.$unset[field] = "");
            }

            const result = await collection.updateOne({_id: change.id}, update);

            if(result && result.matchedCount == 1) {
                written++;
                console.log("  written");
            } else {
                console.log("  NOT WRITTEN: the document was not found any more");
            }
        }
    }

    const open:number = plan.changes.filter(hasChange).length;

    console.log("");

    if(apply) {
        console.log(written + " of " + open + " document(s) changed.");

        if(written > 0)
            console.log("Restart (reload) the server now: every worker keeps the AllowedOrigins collection in memory.");
    } else {
        console.log(open + " document(s) would be changed. Nothing was written.");
    }

    return plan.conflicts.length > 0 || (apply && written != open) ? 1 : 0;
}

//only when started as a script (the tests import the functions above)
if(require.main === module) {
    main().catch(err => {
        console.log("ERROR, the script stopped:");
        console.log(err);
        process.exitCode = 1;
    });
}
