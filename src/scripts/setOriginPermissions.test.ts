import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { OriginPermissions, PERMISSIONS, planPermissionChanges } from './setOriginPermissions';

//tests of the plan of the script (what it would write). No database: the documents are passed in

const LIST:OriginPermissions[] = [
    {origins: ['https://site.example', 'https://other-site.example'], allowRawTrx: true, allowIssuing: true},
    {origins: ['https://xapp.example'], allowRawTrx: false, allowIssuing: true, allowedTransactionTypes: ['SignIn', 'Payment']}
];

test('the fields are set for every document of the application, other applications are not touched', () => {
    const documents:any[] = [
        {_id: 1, origin: 'https://site.example,http://localhost:4200', applicationId: 'app-site'},
        {_id: 2, origin: 'https://second.site.example', applicationId: 'app-site', allowedTransactionTypes: ['Payment']},
        {_id: 3, origin: 'https://xapp.example', applicationId: 'app-xapp', allowRawTrx: true},
        {_id: 4, origin: 'https://someone-else.example', applicationId: 'app-other', allowRawTrx: true}
    ];

    const plan = planPermissionChanges(documents, LIST);

    assert.deepEqual(plan.notFound, ['https://other-site.example']);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.changes.map(change => change.id), [1, 2, 3]);

    assert.deepEqual(plan.changes[0].set, {allowRawTrx: true, allowIssuing: true});
    assert.deepEqual(plan.changes[0].unset, []);
    //'not set' in the list: an existing list of types is removed
    assert.deepEqual(plan.changes[1].set, {allowRawTrx: true, allowIssuing: true});
    assert.deepEqual(plan.changes[1].unset, ['allowedTransactionTypes']);
    assert.deepEqual(plan.changes[2].set, {allowRawTrx: false, allowIssuing: true, allowedTransactionTypes: ['SignIn', 'Payment']});
    assert.deepEqual(plan.changes[2].before, {allowRawTrx: true, allowIssuing: undefined, allowedTransactionTypes: undefined});
});

test('a second run changes nothing', () => {
    const documents:any[] = [
        {_id: 1, origin: 'https://site.example', applicationId: 'app-site', allowRawTrx: true, allowIssuing: true},
        {_id: 3, origin: 'https://xapp.example', applicationId: 'app-xapp', allowRawTrx: false, allowIssuing: true, allowedTransactionTypes: ['SignIn', 'Payment']}
    ];

    const plan = planPermissionChanges(documents, LIST);

    assert.equal(plan.changes.length, 2);

    for(const change of plan.changes) {
        assert.deepEqual(change.set, {});
        assert.deepEqual(change.unset, []);
    }
});

test('an application which is named by two entries with different values is not changed', () => {
    const documents:any[] = [{_id: 1, origin: 'https://site.example,https://xapp.example', applicationId: 'app-both'}];

    const plan = planPermissionChanges(documents, LIST);

    assert.deepEqual(plan.conflicts, ['app-both']);
    assert.deepEqual(plan.changes, []);
});

test('the list of the script has the four applications', () => {
    assert.equal(PERMISSIONS.length, 4);

    for(const entry of PERMISSIONS) {
        assert.equal(entry.origins.length > 0, true);
        assert.equal(entry.origins.every(origin => new URL(origin).origin === origin), true);
        assert.equal(typeof entry.allowRawTrx, 'boolean');
        assert.equal(typeof entry.allowIssuing, 'boolean');
    }

    //nothing is planned for a database which has none of the origins
    const plan = planPermissionChanges([{_id: 1, origin: 'https://someone-else.example', applicationId: 'app-other'}], PERMISSIONS);

    assert.deepEqual(plan.changes, []);
    assert.equal(plan.notFound.length, 5);
});
